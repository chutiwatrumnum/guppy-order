-- ขึ้นทุนต่อตัว 35 -> 40
--
-- ตอนเขียนมี 50 พันธุ์จาก 75 ที่ทุนต่อตัว = 35 และยังไม่มีพันธุ์ไหนอยู่ที่ 40 เลย
-- (ทุนที่ใช้อยู่ทั้งหมด: 0, 35, 37, 50, 60, 65, 75)
--
-- สังเกตอย่างหนึ่ง: ทุนคู่ของพันธุ์กลุ่มนี้ตั้งไว้ที่ 80 มาตลอด ซึ่งไม่เท่ากับ 35 x 2 = 70
-- พอทุนต่อตัวขึ้นเป็น 40 แล้ว 40 x 2 = 80 ลงตัวพอดีกับทุนคู่ที่ใช้อยู่จริง
-- แปลว่าเลข 35 น่าจะค้างมาจากราคาเก่า ส่วน 40 คือทุนจริงที่ร้านจ่ายอยู่แล้ว
--
-- แตะ premium_cost_piece อย่างเดียว ราคาขายไม่ขยับ (ดูหมายเหตุท้ายไฟล์เรื่องกำไรที่หายไป)
-- เงื่อนไขใช้ = 35 ตรง ๆ ไม่ใช้ coalesce ให้พันธุ์ที่ยังไม่ได้คีย์ทุนหลุดออกไปตามเดิม
--
-- บิลเก่าไม่กระทบ: ต้นทุนถูกก๊อปเก็บไว้ใน orders.items ตั้งแต่ตอนออกบิลแล้ว
-- กำไรของบิลที่ออกไปแล้วจึงยังคำนวณจากทุน 35 เหมือนเดิม ซึ่งถูกต้อง
--
-- idempotent: รันซ้ำไม่ทำอะไรเพิ่ม (รอบสองไม่เหลือแถวที่ทุน 35 แล้ว)
--
-- ย้อนกลับได้ตรง ๆ เพราะก่อนรันไม่มีพันธุ์ไหนอยู่ที่ 40:
--   update public.breeds set premium_cost_piece = 35 where premium_cost_piece = 40;

begin;

-- ── 1. บอกก่อนว่าจะแก้ตัวไหนบ้าง ────────────────────────────────────
do $$
declare
  n          int;
  n_already  int;
begin
  select count(*) into n
  from public.breeds
  where premium_cost_piece = 35;

  select count(*) into n_already
  from public.breeds
  where premium_cost_piece = 40;

  if n_already > 0 then
    raise notice 'ℹ️ มีพันธุ์ที่ทุน 40 อยู่ก่อนแล้ว % พันธุ์ — การย้อนกลับจะแยกไม่ออกว่าตัวไหนเป็นตัวไหน', n_already;
  end if;

  if n = 0 then
    raise notice 'ℹ️ ไม่มีพันธุ์ไหนที่ทุน 35 — ไม่มีอะไรต้องแก้ (น่าจะรันไปแล้ว)';
  else
    raise notice '📋 กำลังจะขึ้นทุน % พันธุ์ จาก 35 เป็น 40', n;
  end if;
end $$;

-- ── 2. ขึ้นทุน ──────────────────────────────────────────────────────
update public.breeds
set    premium_cost_piece = 40
where  premium_cost_piece = 35;

-- ── 3. ตรวจผล ──────────────────────────────────────────────────────
do $$
declare
  n_done     int;
  n_left     int;
  n_thin     int;
  worst      int;
begin
  select count(*) into n_done
  from public.breeds where premium_cost_piece = 40;

  select count(*) into n_left
  from public.breeds where premium_cost_piece = 35;

  -- ขายต่ำกว่าทุนคือขายขาดทุน ต้องรู้ทันทีไม่ใช่ไปเจอตอนปิดบัญชี
  select count(*), min(premium_price_piece - premium_cost_piece)
    into n_thin, worst
  from public.breeds
  where premium_cost_piece = 40
    and premium_price_piece is not null
    and premium_price_piece <= premium_cost_piece;

  raise notice '✅ ทุนต่อตัว 40 ตอนนี้มี % พันธุ์ (เหลือที่ 35 อีก % พันธุ์)', n_done, n_left;

  if n_thin > 0 then
    raise notice '⚠️ มี % พันธุ์ที่ราคาขายไม่เกินทุนแล้ว (ต่ำสุดเหลือกำไร %)', n_thin, worst;
  end if;
end $$;

commit;

-- ── หมายเหตุ: กำไรต่อตัวหายไป 5 บาท ────────────────────────────────
--
-- 48 ใน 50 พันธุ์นี้ขายตัวละ 80 กำไรเดิม 45 (56%) ตอนนี้เหลือ 40 (50%)
-- ไม่ได้ขึ้นราคาตามให้เพราะสั่งมาแค่เรื่องทุน
--
-- ถ้าจะรักษากำไรเดิมไว้ที่ 45 ต้องขึ้นราคาต่อตัวเป็น 85:
--
--   update public.breeds
--   set    premium_price_piece = 85
--   where  premium_price_piece = 80
--     and  premium_cost_piece  = 40;
--
-- ราคาคู่/เซ็ตกับทุนคู่/ทุนเซ็ตเป็นเลขที่ตั้งแยกกันอยู่แล้ว ไม่ได้คิดจากทุนต่อตัว
-- (ทุนคู่ 80 / ทุนเซ็ต 150 เป็นค่าที่คีย์เอง) จึงไม่มีอะไรต้องตามแก้ให้ตรงกัน
