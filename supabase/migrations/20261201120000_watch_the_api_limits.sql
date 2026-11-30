-- นับเลขพัสดุที่ยิงไปหาไปรษณีย์ในแต่ละวัน
--
-- โควต้าไปรษณีย์คือ 1,000 เลขพัสดุต่อบัญชีต่อวัน และนับเป็น "เลข" ไม่ใช่ "คำขอ"
-- รวม 20 เลขไว้ในคำขอเดียวก็ยังนับ 20 อยู่ดี
--
-- เดือน ก.ย. 69 โควต้าหมดตั้งแต่เช้าหลังส่งของล็อตใหญ่ ลูกค้ากดเช็คพัสดุเองก็ไม่ได้
-- ทั้งวัน และไม่มีใครรู้ว่ากำลังจะเต็มจนมันเต็มไปแล้ว
--
-- ประมาณเอาจากจำนวนพัสดุ × รอบ cron ก็พอได้คร่าว ๆ แต่ไม่นับการที่ลูกค้ากดเช็คเอง
-- กับการสร้างการ์ดตอนร้านกดแจ้ง ซึ่งเป็นส่วนที่พุ่งขึ้นเฉพาะวันที่ส่งของเยอะ
-- คือวันเดียวกับที่โควต้าเต็มพอดี เลยต้องนับของจริง
--
-- เก็บเป็นรายวันไว้ตลอด แถวละไม่กี่สิบไบต์ ปีละ 365 แถว และได้กราฟย้อนหลังมาฟรี

begin;

create table if not exists public.thaipost_usage (
  -- วันตามเวลาไทย ไม่ใช่ UTC — โควต้าไปรษณีย์รีเซ็ตตามวันของไทย
  -- ฝั่งบอทเป็นคนคิดวันแล้วส่งมา เพราะเซิร์ฟเวอร์ Render รันด้วยเวลา UTC
  day        date primary key,

  -- จำนวน "เลขพัสดุ" ที่ยิงไป ตรงกับหน่วยที่ไปรษณีย์ใช้นับโควต้า
  barcodes   int not null default 0,
  -- จำนวนคำขอ เอาไว้ดูว่ารวมเลขได้ดีแค่ไหน (เลข ÷ คำขอ = เฉลี่ยต่อคำขอ)
  requests   int not null default 0,

  -- ตัวเลขที่ไปรษณีย์บอกเองจาก track_count ในคำตอบ ถ้ามีมา
  -- ของเราเป็นการนับฝั่งเดียว ส่วนตัวนี้คือของจริงจากเจ้าของโควต้า
  -- ยังไม่เคยเห็นค่าจริง เลยต้องยอมให้ว่างได้ และหน้าร้านต้องอ่านออกทั้งสองแบบ
  reported   int,
  reported_limit int,

  updated_at timestamptz not null default now()
);

alter table public.thaipost_usage enable row level security;

-- ร้านเท่านั้น (anon ไม่มี policy = เข้าไม่ได้) บอทใช้ service_role ซึ่งข้าม RLS
drop policy if exists thaipost_usage_authenticated_read on public.thaipost_usage;
create policy thaipost_usage_authenticated_read
  on public.thaipost_usage for select to authenticated
  using (true);

-- ── บวกเพิ่มทีละคำขอ ────────────────────────────────────────────────
--
-- ต้องเป็น RPC เพราะ upsert ของ PostgREST เขียนทับค่าเดิม บวกเพิ่มไม่ได้
-- และบอทอาจยิงหลายคำขอพร้อมกัน (cron กับลูกค้ากดเช็คชนกันได้)
-- บวกในคำสั่งเดียวให้ฐานข้อมูลจัดลำดับเอง ดีกว่าอ่านมาบวกแล้วเขียนกลับ
create or replace function public.bump_thaipost_usage(
  p_day            date,
  p_barcodes       int,
  p_reported       int default null,
  p_reported_limit int default null
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.thaipost_usage (day, barcodes, requests, reported, reported_limit)
  values (p_day, greatest(p_barcodes, 0), 1, p_reported, p_reported_limit)
  on conflict (day) do update
  set barcodes       = public.thaipost_usage.barcodes + greatest(excluded.barcodes, 0),
      requests       = public.thaipost_usage.requests + 1,
      -- ค่าที่ไปรษณีย์บอกเป็นยอดสะสมอยู่แล้ว ทับไปเลย ห้ามบวก
      -- และห้ามทับด้วย null ตอนคำขอนั้นไม่ได้ส่ง track_count มา
      reported       = coalesce(excluded.reported, public.thaipost_usage.reported),
      reported_limit = coalesce(excluded.reported_limit, public.thaipost_usage.reported_limit),
      updated_at     = now();
$$;

revoke all on function public.bump_thaipost_usage(date, int, int, int) from public;
-- บอทเรียกด้วย service_role ส่วน authenticated ไว้ให้เทสจากหน้าร้านได้
grant execute on function public.bump_thaipost_usage(date, int, int, int) to authenticated, service_role;

commit;
