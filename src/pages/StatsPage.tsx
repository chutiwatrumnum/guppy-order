import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Fish, Gift, MessageSquare, Package, Tag, Wallet } from 'lucide-react';
import { toast } from 'sonner';

import { supabase } from '@/lib/supabase';
import { cn } from '@/lib/utils';
import { countFish } from '@/utils/message';
import type { OrderItem } from '@/types';
import Layout from './Layout';
import { PageHeader } from '@/components/PageHeader';
import { Card, CardContent } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { PageLoader } from '@/components/ui/page-loader';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';

// สถิติร้าน — ตอบคำถามเดียวคือ "เดือนหน้าควรสั่งปลาเท่าไหร่ และจะตันตรงไหนก่อน"
//
// หน้าบิลตอบว่าวันนี้ขายได้เท่าไหร่ หน้าบัญชีตอบว่าเดือนนี้เหลือเท่าไหร่
// หน้านี้ตอบว่ารอบหน้าควรเตรียมของแค่ไหน ซึ่งต้องดูย้อนหลังหลายเดือนพร้อมกันถึงจะเห็น
//
// โควต้า API อยู่หน้าเดียวกันเพราะมันคือเพดานของการขาย ไม่ใช่เรื่องเทคนิคแยกต่างหาก
// โควต้าหมดเมื่อไหร่ = ลูกค้าไม่ได้รับแจ้งเตือน = ร้านต้องไล่ตอบเองทีละคน

const BOT_ORIGIN = 'https://line-tacking.onrender.com';

interface OrderRow {
  created_at: string;
  total_fish: number | null;
  total_amount: number | null;
  /** ส่วนลดท้ายบิล — ส่วนลดรายตัวอยู่ใน items ต้องบวกเองทั้งสองที่ */
  discount: number | null;
  status: string | null;
  items: OrderItem[] | null;
}

interface Quota {
  limit: number | null;
  used: number;
  thaipost?: {
    limit: number;
    used: number;
    tokens: number;
    history: Array<{ day: string; barcodes: number; requests: number }>;
  } | null;
}

type Metric = 'fish' | 'baht' | 'bills';

const METRICS: Array<{ key: Metric; label: string; unit: string }> = [
  { key: 'fish', label: 'จำนวนปลา', unit: 'ตัว' },
  { key: 'baht', label: 'ยอดขาย', unit: 'บาท' },
  { key: 'bills', label: 'จำนวนบิล', unit: 'บิล' },
];

const MONTH_NAMES = [
  'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
  'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.',
];

/**
 * วัน/เดือนตามเวลาไทย
 *
 * ห้ามใช้ toISOString() ตรง ๆ — ไทยเร็วกว่า UTC 7 ชม. บิลที่ขายตอนเช้าวันที่ 1
 * จะถูกนับเข้าเดือนก่อนหน้า ซึ่งทำให้ "สัปดาห์แรกขายดี" ที่เรากำลังจะอ่านเพี้ยนทั้งแผ่น
 */
const thaiParts = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + 7 * 60 * 60 * 1000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth(), day: d.getUTCDate() };
};

/**
 * สัปดาห์ที่เท่าไหร่ของเดือน — วันที่ 1–7 คือสัปดาห์ 1 เรื่อยไป
 *
 * ไม่ใช้สัปดาห์ตามปฏิทิน (จ.–อา.) เพราะคำถามของร้านคือ "ต้นเดือนหรือปลายเดือนขายดี"
 * ซึ่งผูกกับวันเงินเดือนออก ไม่ได้ผูกกับวันในสัปดาห์
 *
 * เดือนไหนมี 31 วันจะมีสัปดาห์ที่ 5 โผล่มา 3 วัน จึงต้องอ่านเป็น "ค่าเฉลี่ยต่อวัน"
 * ไม่ใช่ยอดรวม ไม่งั้นสัปดาห์ 5 จะดูแย่กว่าความจริงเสมอ
 */
const weekOfMonth = (day: number) => Math.min(5, Math.floor((day - 1) / 7) + 1);

const DAYS_IN_WEEK_SLOT = [7, 7, 7, 7, 3]; // สัปดาห์ 5 สั้นกว่าเพื่อน

/**
 * ส่วนที่ให้ลูกค้าไปฟรีในบิลหนึ่ง
 *
 * ส่วนลดอยู่สองที่ — ท้ายบิล (orders.discount) กับรายตัว (item.discount)
 * หน้าบิลโชว์แยกกันเพราะคิดเงินต่างจังหวะ แต่คำถามของร้านคือ "ลดไปทั้งหมดกี่บาท"
 * ถ้ารวมแค่ท้ายบิลจะขาดไป และร้านจะอ่านว่าลดน้อยกว่าที่ลดจริง
 *
 * ของแถมไม่ใช่ส่วนลด (ยอดบิลไม่ได้ลด) แต่เป็นปลาที่ออกจากร้านโดยไม่ได้เงิน
 * จึงคิดเป็นเงินตามราคาขายไว้คนละก้อน ไม่เอาไปรวมกับส่วนลด
 */
const giveawayOf = (r: OrderRow) => {
  let discount = Number(r.discount) || 0;
  let freeValue = 0;
  let freeFish = 0;

  for (const item of r.items ?? []) {
    discount += Number(item.discount) || 0;
    const free = Number(item.freeQty) || 0;
    if (free <= 0) continue;
    freeValue += (Number(item.price) || 0) * free;
    freeFish += countFish({ ...item, quantity: free });
  }

  return { discount, freeValue, freeFish };
};

export default function StatsPage() {
  const [rows, setRows] = useState<OrderRow[]>([]);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [quotaFailed, setQuotaFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [metric, setMetric] = useState<Metric>('fish');

  useEffect(() => {
    (async () => {
      // ดึงทั้งหมดทีเดียว — ทั้งร้านมีไม่กี่ร้อยบิล (~300 KB) และตัวเลขที่ต้องดู
      // คือแนวโน้มข้ามเดือน แบ่งหน้าโหลดทีละช่วงจะอ่านแนวโน้มไม่ออก
      const { data, error } = await supabase
        .from('orders')
        .select('created_at, total_fish, total_amount, discount, status, items')
        .order('created_at');

      if (error) {
        toast.error('โหลดข้อมูลสถิติไม่สำเร็จ');
      } else {
        setRows((data ?? []) as OrderRow[]);
      }
      setLoading(false);

      // บอทหลับอยู่ก็ได้ — สถิติการขายไม่ได้ขึ้นกับโควต้า ปล่อยให้ขาดไปอันเดียว
      try {
        const res = await fetch(`${BOT_ORIGIN}/quota`);
        if (!res.ok) throw new Error(String(res.status));
        setQuota(await res.json());
      } catch {
        setQuotaFailed(true);
      }
    })();
  }, []);

  // บิลที่ยกเลิกไม่ใช่ยอดขาย และห้ามเอามาคิดว่าต้องสั่งปลาเท่าไหร่
  const live = useMemo(() => rows.filter((r) => r.status !== 'cancelled'), [rows]);

  const months = useMemo(() => {
    const acc = new Map<
      string,
      {
        key: string;
        label: string;
        fish: number;
        baht: number;
        bills: number;
        discount: number;
        freeValue: number;
        weeks: number[];
      }
    >();

    for (const r of live) {
      const { year, month, day } = thaiParts(r.created_at);
      const key = `${year}-${String(month + 1).padStart(2, '0')}`;

      if (!acc.has(key)) {
        acc.set(key, {
          key,
          label: `${MONTH_NAMES[month]} ${String((year + 543) % 100).padStart(2, '0')}`,
          fish: 0,
          baht: 0,
          bills: 0,
          discount: 0,
          freeValue: 0,
          weeks: [0, 0, 0, 0, 0],
        });
      }

      const m = acc.get(key)!;
      const fish = r.total_fish || 0;
      const given = giveawayOf(r);
      m.fish += fish;
      m.baht += Number(r.total_amount) || 0;
      m.bills += 1;
      m.discount += given.discount;
      m.freeValue += given.freeValue;
      m.weeks[weekOfMonth(day) - 1] += fish;
    }

    return [...acc.values()].sort((a, b) => a.key.localeCompare(b.key));
  }, [live]);

  /**
   * ปลาต่อวันในแต่ละสัปดาห์ของเดือน เฉลี่ยทุกเดือนที่มีข้อมูล
   *
   * เฉลี่ย "ต่อวัน" ไม่ใช่ยอดรวม เพราะสัปดาห์ 5 มีแค่ 1–3 วัน
   * เทียบยอดรวมกันตรง ๆ จะสรุปผิดว่าปลายเดือนขายไม่ออก
   */
  const weekRate = useMemo(() => {
    if (months.length === 0) return [];
    return DAYS_IN_WEEK_SLOT.map((days, i) => {
      const total = months.reduce((sum, m) => sum + m.weeks[i], 0);
      return { week: i + 1, perDay: total / (days * months.length), total };
    });
  }, [months]);

  /**
   * ลดกับแถมไปเท่าไหร่แล้ว
   *
   * คิดเป็น % ของ "ยอดเต็ม" คือยอดที่เก็บได้บวกส่วนที่ให้ไป ไม่ใช่ % ของยอดที่เก็บได้
   * ไม่งั้นตัวเลขจะดูน้อยกว่าความจริง เพราะส่วนที่ลดไปไม่ได้อยู่ในตัวหารแล้ว
   */
  const giveaway = useMemo(() => {
    let discount = 0;
    let freeValue = 0;
    let freeFish = 0;
    let discountedBills = 0;
    let freeBills = 0;

    for (const r of live) {
      const given = giveawayOf(r);
      discount += given.discount;
      freeValue += given.freeValue;
      freeFish += given.freeFish;
      if (given.discount > 0) discountedBills += 1;
      if (given.freeValue > 0) freeBills += 1;
    }

    const collected = live.reduce((sum, r) => sum + (Number(r.total_amount) || 0), 0);
    const total = discount + freeValue;
    const full = collected + total;

    return {
      discount,
      freeValue,
      freeFish,
      discountedBills,
      freeBills,
      total,
      pct: full > 0 ? (total / full) * 100 : 0,
      avgDiscount: discountedBills > 0 ? Math.round(discount / discountedBills) : 0,
    };
  }, [live]);

  const breeds = useMemo(() => {
    // รวมชื่อที่ต่างกันแค่ตัวพิมพ์ใหญ่เล็กหรือช่องว่างเข้าด้วยกัน
    //
    // ในข้อมูลจริงมี 16 จาก 101 ชื่อที่ซ้ำกันแบบนี้ เช่น "Pink Mosaic" 23 ตัว
    // กับ "Pink mosaic" 27 ตัว ซึ่งคือปลาตัวเดียวกัน แยกกันอยู่คนละแถว
    // ปล่อยไว้จะอ่านว่าขายได้ 27 แล้วสั่งของเข้าตามนั้น ทั้งที่ของจริงไป 50
    //
    // โชว์ด้วยสะกดแบบที่ขายได้มากที่สุด เพื่อให้ชื่อที่เห็นตรงกับที่ร้านคุ้น
    const acc = new Map<
      string,
      { fish: number; baht: number; spellings: Map<string, number> }
    >();

    for (const r of live) {
      for (const item of r.items ?? []) {
        const fish = countFish(item);
        if (fish === 0) continue; // อาหารไม่ใช่ปลา ไม่เกี่ยวกับการสั่งของเข้า

        const key = item.breedName.trim().toLowerCase().replace(/\s+/g, ' ');
        const cur = acc.get(key) ?? { fish: 0, baht: 0, spellings: new Map<string, number>() };
        cur.fish += fish;
        cur.baht += item.price * Math.max(0, item.quantity - (item.freeQty || 0));
        cur.spellings.set(
          item.breedName.trim(),
          (cur.spellings.get(item.breedName.trim()) || 0) + fish
        );
        acc.set(key, cur);
      }
    }

    return [...acc.values()]
      .map((b) => ({
        name: [...b.spellings.entries()].sort((x, y) => y[1] - x[1])[0][0],
        fish: b.fish,
        baht: b.baht,
        /** มีการสะกดหลายแบบ = ร้านน่าจะมีสายพันธุ์ซ้ำในหน้าตั้งค่า */
        variants: b.spellings.size,
      }))
      .sort((a, b) => b.fish - a.fish);
  }, [live]);

  const duplicateNames = useMemo(
    () => breeds.filter((b) => b.variants > 1).length,
    [breeds]
  );

  if (loading) return <PageLoader />;

  const metricInfo = METRICS.find((m) => m.key === metric)!;
  const monthValue = (m: (typeof months)[number]) =>
    metric === 'fish' ? m.fish : metric === 'baht' ? m.baht : m.bills;
  const monthMax = Math.max(1, ...months.map(monthValue));
  const giveMax = Math.max(1, ...months.map((m) => m.discount + m.freeValue));

  const recent = months.slice(-3);
  const recentAvgFish = recent.length
    ? Math.round(recent.reduce((s, m) => s + m.fish, 0) / recent.length)
    : 0;
  const bestWeek = weekRate.length
    ? weekRate.reduce((a, b) => (b.perDay > a.perDay ? b : a))
    : null;

  return (
    <Layout>
      <div className="space-y-4">
        <PageHeader
          title="สถิติร้าน"
          description="ขายดีช่วงไหน สายพันธุ์ไหนไปเร็ว และระบบจะตันเมื่อไหร่"
        />

        {/* ───────── เพดานของระบบ ───────── */}
        <div className="grid gap-3 sm:grid-cols-2">
          <QuotaMeter
            icon={MessageSquare}
            title="ข้อความ LINE"
            note="รีเซ็ตทุกวันที่ 1"
            used={quota?.used ?? 0}
            limit={quota?.limit ?? null}
            unavailable={quotaFailed}
            // เดือนนี้ผ่านไปกี่ส่วนแล้ว ใช้คาดว่าจะหมดวันไหน
            elapsed={new Date().getDate()}
            span={new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate()}
            spanLabel="วันของเดือน"
          />

          <QuotaMeter
            icon={Package}
            title="เลขพัสดุไปรษณีย์"
            note={
              quota?.thaipost
                ? `รีเซ็ตทุกวัน · ${quota.thaipost.tokens} บัญชี`
                : 'รีเซ็ตทุกวัน'
            }
            used={quota?.thaipost?.used ?? 0}
            limit={quota?.thaipost?.limit ?? null}
            unavailable={quotaFailed || (!!quota && !quota.thaipost)}
            // โควต้าไปรษณีย์เป็นรายวัน คิดจากชั่วโมงที่ผ่านไปแทนวันที่
            elapsed={Math.max(1, new Date().getHours())}
            span={24}
            spanLabel="ชั่วโมงของวัน"
            history={quota?.thaipost?.history}
          />
        </div>

        {months.length === 0 ? (
          <Card>
            <CardContent className="text-muted-foreground py-10 text-center text-sm">
              ยังไม่มีบิลให้สรุป
            </CardContent>
          </Card>
        ) : (
          <>
            {/* ───────── สรุปสั้น ๆ ก่อน ───────── */}
            <Card>
              <CardContent className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat icon={Fish} label="ปลาที่ขายไปทั้งหมด" value={`${totalOf(months, 'fish').toLocaleString()} ตัว`} />
                <Stat icon={Wallet} label="ยอดขายรวม" value={`฿${totalOf(months, 'baht').toLocaleString()}`} />
                <Stat
                  icon={Fish}
                  label="เฉลี่ย 3 เดือนล่าสุด"
                  value={`${recentAvgFish.toLocaleString()} ตัว/เดือน`}
                />
                <Stat
                  icon={AlertTriangle}
                  label="สัปดาห์ที่ขายดีที่สุด"
                  value={bestWeek ? `สัปดาห์ ${bestWeek.week}` : '—'}
                />
              </CardContent>
            </Card>

            {/* ───────── ลดกับแถมไปเท่าไหร่ ───────── */}
            <Card>
              <CardContent className="space-y-4">
                <div>
                  <p className="font-medium">ลดกับแถมไปเท่าไหร่</p>
                  <p className="text-muted-foreground text-xs">
                    ส่วนลดท้ายบิลกับลดรายตัวรวมกัน · ของแถมคิดเป็นเงินตามราคาที่ตั้งขาย
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                  <Stat
                    icon={Tag}
                    label="ส่วนลดที่ให้ไป"
                    value={`฿${giveaway.discount.toLocaleString()}`}
                    hint={
                      giveaway.discountedBills > 0
                        ? `${giveaway.discountedBills} บิล · เฉลี่ย ฿${giveaway.avgDiscount.toLocaleString()}/บิล`
                        : 'ยังไม่เคยลด'
                    }
                  />
                  <Stat
                    icon={Gift}
                    label="มูลค่าของแถม"
                    value={`฿${giveaway.freeValue.toLocaleString()}`}
                    hint={
                      giveaway.freeBills > 0
                        ? `${giveaway.freeFish.toLocaleString()} ตัว จาก ${giveaway.freeBills} บิล`
                        : 'ยังไม่เคยแถม'
                    }
                  />
                  <Stat
                    icon={Wallet}
                    label="รวมที่ให้ไปฟรี"
                    value={`฿${giveaway.total.toLocaleString()}`}
                    hint={`${giveaway.pct.toFixed(1)}% ของยอดเต็ม`}
                  />
                </div>

                <Separator />

                {/* รายเดือน — ยอดรวมบอกไม่ได้ว่าเดือนไหนใจดีเกินตัว */}
                <div className="space-y-2">
                  {months.map((m) => {
                    const total = m.discount + m.freeValue;
                    return (
                      <div key={m.key} className="flex items-center gap-3">
                        <span className="text-muted-foreground w-14 shrink-0 text-xs">
                          {m.label}
                        </span>
                        <div className="bg-muted flex h-5 flex-1 overflow-hidden rounded">
                          <div
                            className="bg-primary/70 h-full"
                            style={{ width: `${(m.discount / giveMax) * 100}%` }}
                            title={`ส่วนลด ฿${m.discount.toLocaleString()}`}
                          />
                          <div
                            className="bg-success/60 h-full"
                            style={{ width: `${(m.freeValue / giveMax) * 100}%` }}
                            title={`ของแถม ฿${m.freeValue.toLocaleString()}`}
                          />
                        </div>
                        <span className="w-16 shrink-0 text-right text-xs tabular-nums">
                          {total > 0 ? `฿${total.toLocaleString()}` : '–'}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="text-muted-foreground flex items-center gap-4 text-[11px]">
                  <span className="flex items-center gap-1.5">
                    <span className="bg-primary/70 size-2.5 rounded-sm" /> ส่วนลด
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="bg-success/60 size-2.5 rounded-sm" /> ของแถม
                  </span>
                </div>
              </CardContent>
            </Card>

            {/* ───────── รายเดือน ───────── */}
            <Card>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-medium">แต่ละเดือนขายได้เท่าไหร่</p>
                    <p className="text-muted-foreground text-xs">
                      ดูแนวโน้มว่าต้องเตรียมของมากขึ้นหรือน้อยลง
                    </p>
                  </div>
                  <Tabs value={metric} onValueChange={(v) => setMetric(v as Metric)}>
                    <TabsList>
                      {METRICS.map((m) => (
                        <TabsTrigger key={m.key} value={m.key} className="text-xs">
                          {m.label}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </Tabs>
                </div>

                {/* แท่งตั้ง อ่านง่ายกว่าเมื่อเทียบเดือนต่อเดือนตามลำดับเวลา */}
                <div className="flex items-end gap-1.5 sm:gap-3" style={{ height: 180 }}>
                  {months.map((m) => {
                    const value = monthValue(m);
                    return (
                      <div key={m.key} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                        <span className="text-muted-foreground text-[10px] tabular-nums sm:text-xs">
                          {metric === 'baht' ? Math.round(value / 1000) + 'k' : value.toLocaleString()}
                        </span>
                        <div
                          className="bg-primary/80 w-full rounded-t-sm"
                          style={{ height: `${Math.max(2, (value / monthMax) * 100)}%` }}
                          title={`${m.label}: ${value.toLocaleString()} ${metricInfo.unit}`}
                        />
                        <span className="text-muted-foreground truncate text-[10px] sm:text-xs">
                          {m.label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </CardContent>
            </Card>

            {/* ───────── สัปดาห์ไหนขายดี ───────── */}
            <Card>
              <CardContent className="space-y-4">
                <div>
                  <p className="font-medium">สัปดาห์ไหนของเดือนขายดี</p>
                  <p className="text-muted-foreground text-xs">
                    เฉลี่ยปลาต่อวันจาก {months.length} เดือนที่ผ่านมา — เทียบต่อวันเพราะสัปดาห์ที่ 5
                    มีแค่ 1–3 วัน
                  </p>
                </div>

                <div className="space-y-2">
                  {weekRate.map((w) => {
                    const max = Math.max(...weekRate.map((x) => x.perDay));
                    const best = bestWeek?.week === w.week;
                    return (
                      <div key={w.week} className="flex items-center gap-3">
                        <span className="text-muted-foreground w-20 shrink-0 text-xs">
                          สัปดาห์ {w.week}
                          <span className="block text-[10px]">
                            วันที่ {(w.week - 1) * 7 + 1}–{w.week === 5 ? 31 : w.week * 7}
                          </span>
                        </span>
                        <div className="bg-muted h-6 flex-1 overflow-hidden rounded">
                          <div
                            className={cn('h-full rounded', best ? 'bg-primary' : 'bg-primary/40')}
                            style={{ width: `${Math.max(2, (w.perDay / max) * 100)}%` }}
                          />
                        </div>
                        <span className="w-24 shrink-0 text-right text-xs tabular-nums">
                          {w.perDay.toFixed(1)} ตัว/วัน
                        </span>
                      </div>
                    );
                  })}
                </div>

                <Separator />

                {/* ตารางดิบไว้เทียบรายเดือน — ค่าเฉลี่ยซ่อนเดือนที่ผิดปกติไว้ข้างใน */}
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-muted-foreground">
                        <th className="pb-1 text-left font-medium">เดือน</th>
                        {[1, 2, 3, 4, 5].map((w) => (
                          <th key={w} className="pb-1 text-right font-medium">
                            สัปดาห์ {w}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {months.map((m) => {
                        const peak = Math.max(...m.weeks);
                        return (
                          <tr key={m.key} className="border-t">
                            <td className="py-1 whitespace-nowrap">{m.label}</td>
                            {m.weeks.map((v, i) => (
                              <td
                                key={i}
                                className={cn(
                                  'py-1 text-right tabular-nums',
                                  v > 0 && v === peak ? 'text-primary font-semibold' : 'text-muted-foreground'
                                )}
                              >
                                {v || '–'}
                              </td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>

            {/* ───────── สายพันธุ์ ───────── */}
            <Card>
              <CardContent className="space-y-4">
                <div>
                  <p className="font-medium">สายพันธุ์ที่ขายไปมากที่สุด</p>
                  <p className="text-muted-foreground text-xs">
                    นับเป็นตัว (คู่ = 2 ชุด = 3) ตลอดทุกเดือนที่มีข้อมูล
                  </p>
                </div>

                <div className="space-y-1.5">
                  {breeds.slice(0, 15).map((b) => (
                    <div key={b.name} className="flex items-center gap-3">
                      <span className="w-36 shrink-0 truncate text-xs sm:w-48" title={b.name}>
                        {b.name}
                      </span>
                      <div className="bg-muted h-5 flex-1 overflow-hidden rounded">
                        <div
                          className="bg-primary/60 h-full rounded"
                          style={{ width: `${Math.max(2, (b.fish / breeds[0].fish) * 100)}%` }}
                        />
                      </div>
                      <span className="w-14 shrink-0 text-right text-xs tabular-nums">
                        {b.fish} ตัว
                      </span>
                    </div>
                  ))}
                </div>

                {breeds.length > 15 && (
                  <p className="text-muted-foreground text-xs">
                    และอีก {breeds.length - 15} สายพันธุ์
                  </p>
                )}

                {/* ชื่อซ้ำทำให้ยอดของปลาตัวเดียวกันถูกหารออกเป็นสองแถว หน้านี้รวมให้แล้ว
                    นับจากบิลย้อนหลัง จึงรวมสายพันธุ์ที่เปลี่ยนชื่อหรือลบไปแล้วด้วย
                    — ไม่ได้แปลว่าทั้งหมดยังซ้ำอยู่ในหน้าตั้งค่าตอนนี้ */}
                {duplicateNames > 0 && (
                  <div className="text-warning bg-warning/5 flex items-start gap-2 rounded-lg px-3 py-2 text-xs">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    <span>
                      มี {duplicateNames} สายพันธุ์ที่เคยสะกดไว้หลายแบบในบิลเก่า (ต่างกันแค่ตัวพิมพ์ใหญ่เล็ก)
                      ยอดด้านบนรวมให้แล้ว — ถ้ายังมีชื่อซ้ำค้างในหน้าตั้งค่า ควรลบให้เหลือรายการเดียว
                      เพราะราคากับสต๊อกของสองรายการนั้นแยกกันอยู่
                    </span>
                  </div>
                )}
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </Layout>
  );
}

const totalOf = (
  months: Array<{ fish: number; baht: number; bills: number }>,
  key: 'fish' | 'baht' | 'bills'
) => months.reduce((s, m) => s + m[key], 0);

function Stat({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: typeof Fish;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div>
      <p className="text-muted-foreground flex items-center gap-1 text-xs">
        <Icon className="size-3.5" />
        {label}
      </p>
      <p className="mt-0.5 font-semibold tabular-nums">{value}</p>
      {hint && <p className="text-muted-foreground mt-0.5 text-[11px]">{hint}</p>}
    </div>
  );
}

/**
 * มิเตอร์โควต้าหนึ่งอัน พร้อมคาดการณ์ว่าจะเต็มเมื่อไหร่
 *
 * คาดจากอัตราที่ใช้มาถึงตอนนี้ ไม่ใช่ค่าเฉลี่ยทั้งช่วง — ช่วงที่ขายดีจะได้เห็นสัญญาณ
 * ตั้งแต่ยังแก้ทัน ไม่ใช่รู้ตอนเต็มไปแล้วเหมือนที่เกิดมาสองครั้ง (ก.ย. และ พ.ย. 69)
 */
function QuotaMeter({
  icon: Icon,
  title,
  note,
  used,
  limit,
  unavailable,
  elapsed,
  span,
  spanLabel,
  history,
}: {
  icon: typeof Package;
  title: string;
  note: string;
  used: number;
  limit: number | null;
  unavailable?: boolean;
  elapsed: number;
  span: number;
  spanLabel: string;
  history?: Array<{ day: string; barcodes: number; requests: number }>;
}) {
  if (unavailable) {
    return (
      <Card>
        <CardContent className="space-y-2">
          <p className="flex items-center gap-2 font-medium">
            <Icon className="text-muted-foreground size-4" /> {title}
          </p>
          <p className="text-muted-foreground bg-muted/40 rounded-lg px-3 py-2 text-xs">
            ดึงตัวเลขจากบอทไม่ได้ตอนนี้ — บอทอาจหลับอยู่ ลองรีเฟรชอีกครั้งครับ
          </p>
        </CardContent>
      </Card>
    );
  }

  const perUnit = used / Math.max(1, elapsed);
  const projected = Math.round(perUnit * span);
  const willRunOut = !!limit && projected > limit;
  const runOutAt = limit && perUnit > 0 ? Math.ceil(limit / perUnit) : null;
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
  const histMax = Math.max(1, ...(history ?? []).map((h) => h.barcodes));

  return (
    <Card>
      <CardContent className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <p className="flex items-center gap-2 font-medium">
            <Icon className="text-muted-foreground size-4" /> {title}
          </p>
          <span className="text-muted-foreground text-xs">{note}</span>
        </div>

        <div className="flex items-baseline justify-between">
          <span className="text-2xl font-semibold tabular-nums">
            {used.toLocaleString()}
            <span className="text-muted-foreground text-base font-normal">
              {' / '}
              {limit?.toLocaleString() ?? 'ไม่จำกัด'}
            </span>
          </span>
          <span className="text-muted-foreground text-xs">
            {elapsed} จาก {span} {spanLabel}
          </span>
        </div>

        {limit && (
          <>
            <div className="bg-muted h-2 overflow-hidden rounded-full">
              <div
                className={cn('h-full rounded-full', willRunOut ? 'bg-warning' : 'bg-primary')}
                style={{ width: `${pct}%` }}
              />
            </div>

            {willRunOut ? (
              <div className="text-warning flex items-start gap-1.5 text-xs">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  อัตรานี้จะเต็มราว{spanLabel === 'ชั่วโมงของวัน' ? 'เวลา' : 'วันที่'} {runOutAt}
                  {spanLabel === 'ชั่วโมงของวัน' ? ' น.' : ''} — คาดทั้งช่วง{' '}
                  {projected.toLocaleString()}
                </span>
              </div>
            ) : (
              <p className="text-muted-foreground text-xs">
                อัตรานี้ทั้งช่วงจะใช้ราว {projected.toLocaleString()} จาก {limit.toLocaleString()}
              </p>
            )}
          </>
        )}

        {/* ย้อนหลังไว้ดูว่าวันที่ส่งของเยอะพุ่งไปแค่ไหน ค่าของวันนี้อย่างเดียวบอกไม่ได้ */}
        {history && history.length > 1 && (
          <div className="flex h-8 items-end gap-0.5 pt-1">
            {[...history].reverse().map((h) => (
              <div
                key={h.day}
                className="bg-primary/30 min-h-[2px] flex-1 rounded-t-sm"
                style={{ height: `${(h.barcodes / histMax) * 100}%` }}
                title={`${h.day}: ${h.barcodes.toLocaleString()} เลข · ${h.requests} คำขอ`}
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
