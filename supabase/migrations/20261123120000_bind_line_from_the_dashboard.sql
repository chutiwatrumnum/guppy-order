-- ผูกบัญชี LINE ให้บิลจากหน้าร้านได้เอง
--
-- บิล B20261122-0624: ลูกค้าเปิดลิงก์ใบสรุปด้วย LINE บัญชีหนึ่ง แล้วทักแชทมาด้วยอีกบัญชีหนึ่ง
-- บิลจึงผูกกับบัญชีที่ไม่เคยแอด OA เลย ร้านกด "แจ้งลูกค้า" สองรอบ ระบบบอกสำเร็จทั้งสองรอบ
-- (LINE ตอบ 200 ให้ push ที่ส่งหาคนที่ไม่ได้เป็นเพื่อน แล้วทิ้งข้อความนั้นเงียบ ๆ)
-- ลูกค้าไม่ได้อะไรสักข้อความ แล้วมาถามเองในแชทว่าของจะถึงเมื่อไหร่
--
-- ของเดิมมีแต่ "ปลดการผูก" ทางเดียว — ปลดแล้วต้องให้ลูกค้าเปิดลิงก์ใหม่ด้วยบัญชีที่ถูก
-- ซึ่งแปลว่าต้องไปรบกวนลูกค้าทุกครั้งที่ร้านผูกผิด
--
-- LINE ไม่มีทางลัดให้เลย:
--   * OA Manager ไม่แสดง user id ให้ก๊อป
--   * GET /v2/bot/followers/ids ตอบ 403 (ต้องเป็นบัญชีรับรอง)
-- เหลือทางเดียวคือเก็บ id ตอนลูกค้าขยับ ซึ่งบอทเห็นอยู่แล้วทุกครั้งที่มีคนทักมา แต่ทิ้งทันที
--
-- ตารางนี้คือที่เก็บ id เหล่านั้น หน้าร้านจะได้มีรายชื่อให้เลือกตอนผูก

begin;

-- ── 1. คนที่เคยทักมาหา OA ────────────────────────────────────────────
--
-- ไม่ใช่ตารางลูกค้า — customers คือคนที่เคยซื้อ ส่วนตารางนี้คือ "บัญชี LINE ที่ push ถึงได้"
-- คนทักมาถามเฉย ๆ ไม่เคยซื้อก็อยู่ในนี้ และคนที่ซื้อแต่ไม่เคยทักก็ไม่อยู่
create table if not exists public.line_contacts (
  -- รูปแบบเดียวกับที่ link_order_line_user ตรวจ ขยะเข้ามาแล้ว push ไม่ถึงอยู่ดี
  line_user_id    text primary key check (line_user_id ~ '^U[0-9a-f]{32}$'),

  -- ชื่อที่ร้านใช้เลือกในรายการ ดึงสดจาก LINE ทุกครั้งที่ทักมา
  -- ลูกค้าเปลี่ยนชื่อ LINE แล้วรายการนี้ต้องเปลี่ยนตาม ไม่งั้นร้านหาไม่เจอ
  display_name    text,
  picture_url     text,

  -- เรียงรายการด้วยคอลัมน์นี้ — คนที่เพิ่งคุยอยู่ต้องอยู่บนสุด
  -- เพราะตอนร้านกดผูก ร้านกำลังเปิดแชทคนนั้นค้างอยู่แทบทุกครั้ง
  last_message_at timestamptz not null default now(),
  created_at      timestamptz not null default now()
);

create index if not exists line_contacts_last_message_idx
  on public.line_contacts(last_message_at desc);

alter table public.line_contacts enable row level security;

-- ร้านเท่านั้น (anon ไม่มี policy = เข้าไม่ได้) บอทใช้ service_role ซึ่งข้าม RLS
drop policy if exists line_contacts_authenticated_all on public.line_contacts;
create policy line_contacts_authenticated_all
  on public.line_contacts for all to authenticated
  using (true) with check (true);

-- ── 2. ผูกบิลกับบัญชีที่ร้านเลือก ────────────────────────────────────
--
-- ต่างจาก link_order_line_user ตรงที่ตัวนั้นเป็นฝั่งลูกค้า (anon ถือ token มากด)
-- จึงต้องล็อกไว้ว่าคนแรกที่เปิดเป็นเจ้าของ ไม่งั้นใครส่งลิงก์ต่อก็ยึดการแจ้งเตือนไปได้
--
-- ตัวนี้ร้านเป็นคนกดจากหน้าบิล และร้านคือคนที่รู้ว่าคุยอยู่กับใคร
-- จึงทับของเดิมได้เลยโดยไม่ต้องกดปลดก่อน — เป็นการแก้ให้ถูก ไม่ใช่การแย่ง
create or replace function public.bind_order_line_user(
  p_order_id     uuid,
  p_line_user_id text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  o          public.orders%rowtype;
  disp       text;
  n_missing  int;
begin
  if p_line_user_id !~ '^U[0-9a-f]{32}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_user_id');
  end if;

  select * into o from public.orders where id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if o.line_user_id = p_line_user_id then
    return jsonb_build_object('ok', false, 'reason', 'already_linked');
  end if;

  select display_name into disp
  from public.line_contacts
  where line_user_id = p_line_user_id;

  -- ชื่อเดิมคือชื่อของบัญชีที่กำลังจะเลิกใช้ เก็บไว้ไม่ได้ ไม่งั้นการ์ดบิลจะโกหกว่าคุยกับใครอยู่
  -- ไม่รู้ชื่อก็ปล่อยว่าง หน้าร้านมีข้อความสำรองให้อยู่แล้ว
  update public.orders
  set line_user_id      = p_line_user_id,
      line_display_name = disp
  where id = p_order_id;

  if o.customer_id is not null then
    update public.customers
    set line_user_id      = p_line_user_id,
        line_display_name = disp
    where id = o.customer_id;
  end if;

  -- orders_sync_parcel_subscription ทำงานไปแล้วจาก update ข้างบน (trigger ดัก line_user_id)
  -- แต่มันกลืน error ทิ้งเพื่อไม่ให้การบันทึกบิลพัง เลยต้องตรวจผลเอง
  --
  -- เคสที่ย้ายไม่ได้คือเลขพัสดุถูกบิลอื่นถือไว้กับบัญชี LINE คนอื่น
  -- การผูกสำเร็จแล้วจริง แต่แจ้งเตือนพัสดุจะยังไม่ไปหาบัญชีใหม่ ต้องบอกร้านให้รู้
  select count(*) into n_missing
  from unnest(coalesce(o.tracking_numbers, '{}')) as t(tracking)
  where not exists (
    select 1 from public.parcel_subscriptions s
    where s.tracking_number = t.tracking
      and s.line_user_id = p_line_user_id
  );

  return jsonb_build_object(
    'ok', true,
    'display_name', disp,
    'tracking_stuck', n_missing > 0
  );
end;
$$;

revoke all on function public.bind_order_line_user(uuid, text) from public;
-- ร้านเท่านั้น ลูกค้าห้ามเรียกเด็ดขาด — เรียกได้เมื่อไหร่คือยึดบิลคนอื่นได้ทุกใบ
grant execute on function public.bind_order_line_user(uuid, text) to authenticated;

commit;

-- ── หมายเหตุ ────────────────────────────────────────────────────────
--
-- ตารางเริ่มจากว่างเปล่าและเติมเองไม่ได้ ต้องรอให้ลูกค้าทักเข้ามาหลังบอทตัวใหม่ขึ้น
-- LINE ไม่มี API ให้ดึงรายชื่อเพื่อนย้อนหลัง (403 สำหรับบัญชีที่ไม่ได้รับรอง)
--
-- บิล B20261122-0624 ที่เป็นต้นเรื่องจึงยังต้องให้ลูกค้ากดลิงก์หรือทักมาอีกครั้งหนึ่ง
-- ตัวนี้แก้ให้ครั้งถัด ๆ ไป ซึ่งลูกค้าส่วนใหญ่ทักมาก่อนสั่งของอยู่แล้ว
