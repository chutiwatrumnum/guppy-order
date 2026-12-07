import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  Check,
  Copy,
  ExternalLink,
  Loader2,
  MessageCircle,
  Pencil,
  Receipt,
  Send,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';

import { supabase } from '@/lib/supabase';
import PromptPayQR from '@/components/PromptPayQR';
import {
  closeLiffWindow,
  getLineFriendship,
  getLineProfile,
  OA_ADD_FRIEND_URL,
} from '@/utils/liff';
import { normalizeThaiPhone, validateShippingContact } from '@/utils/address';
import { cn } from '@/lib/utils';
import { FARM } from '@/config/farm';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import { PageLoader } from '@/components/ui/page-loader';

// หน้านี้เปิดได้โดยไม่ต้องล็อกอิน — ทุกอย่างผ่าน RPC ที่รับ token เท่านั้น
// ห้ามเรียกตารางตรง ๆ ในไฟล์นี้ anon ไม่มีสิทธิ์อยู่แล้วและไม่ควรมี

interface PublicOrder {
  order_number: string;
  created_at: string;
  items: Array<{
    breedName: string;
    type: 'piece' | 'pair' | 'set';
    quantity: number;
    price: number;
    gender?: string;
    discount?: number;
    freeQty?: number;
    kind?: 'fish' | 'food';
  }>;
  total_amount: number;
  total_fish: number;
  shipping_fee: number;
  discount: number;
  status: string;
  payment_status: string;
  paid_amount?: number;
  tracking_number?: string | null;
  tracking_numbers?: string[] | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  customer_address?: string | null;
  note?: string | null;
  // สถานะสลิปใบล่าสุด — null คือยังไม่เคยส่ง
  slip_status?: 'pending' | 'confirmed' | 'rejected' | null;
  /** เหตุผลที่ร้านปฏิเสธสลิปใบล่าสุด */
  slip_note?: string | null;
  line_display_name?: string | null;
  /** ชื่อในบิลนี้ลูกค้าเป็นคนกรอกเอง ไม่ใช่ร้านใส่ให้ */
  contact_from_customer?: boolean;
  payment: {
    promptpay_id?: string | null;
    bank_name?: string | null;
    account_number?: string | null;
    account_name?: string | null;
  };
}

type BadgeVariant = React.ComponentProps<typeof Badge>['variant'];

/**
 * ทางกลับเข้าแอปไลน์สำหรับคนที่เปิดใบสรุปในเบราว์เซอร์ธรรมดา
 *
 * ในแอปไลน์ใช้ liff.closeWindow() ปิดกลับไปที่แชทได้ตรง ๆ อยู่แล้ว
 * นอกแอปปิดแท็บแทนลูกค้าไม่ได้ ต้องส่งกลับเข้าไลน์ด้วยลิงก์แทน
 * ยังไม่ได้ตั้งลิงก์ร้านใน FARM.lineUrl ก็พากลับไปหน้ารายการแชทของไลน์ไปก่อน
 */
const LINE_CHAT_URL = FARM.lineUrl || 'https://line.me/R/nv/chat';

/**
 * ลายนิ้วมือของไฟล์ ไว้ให้ร้านรู้ว่าสลิปใบนี้เคยส่งมาแล้วหรือยัง
 *
 * ไม่ได้อ่านอะไรจากรูป แค่ย่อยไฟล์ทั้งก้อนเป็นเลขชุดเดียว
 * crypto.subtle ต้องการ https ซึ่ง LIFF เป็นอยู่แล้ว แต่ถ้าพลาดก็ไม่ควรทำให้อัปสลิปไม่ได้
 */
async function fileHash(file: File): Promise<string | null> {
  try {
    const buf = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}

/**
 * ชื่อที่เอาไปตั้งไว้ในช่อง "ชื่อผู้รับ"
 *
 * ชื่อในบิลเชื่อได้ก็ต่อเมื่อลูกค้าเป็นคนกรอกเอง (contact_from_customer)
 * ถ้าร้านเป็นคนใส่ ปล่อยว่างไว้ดีกว่าตั้งชื่อผิดไว้ให้ลูกค้ากดผ่าน —
 * ชื่อ LINE พอใช้เป็นตัวตั้งได้ เพราะอย่างน้อยก็มาจากบัญชีของเจ้าตัวเอง
 */
function nameSuggestion(order: PublicOrder, displayName?: string | null): string {
  if (order.contact_from_customer && order.customer_name) return order.customer_name;
  return displayName || '';
}

const TYPE_LABEL: Record<string, string> = { piece: 'ตัว', pair: 'คู่', set: 'ชุด' };
const GENDER_LABEL: Record<string, string> = { male: '♂', female: '♀', mixed: '⚥' };

const PAYMENT_TEXT: Record<string, { text: string; variant: BadgeVariant }> = {
  unpaid: { text: 'รอชำระเงิน', variant: 'warning' },
  deposit: { text: 'ชำระมัดจำแล้ว', variant: 'soft' },
  paid: { text: 'ชำระเงินแล้ว', variant: 'success' },
};

const STATUS_TEXT: Record<string, { text: string; variant: BadgeVariant }> = {
  pending: { text: 'กำลังเตรียมของ', variant: 'muted' },
  shipped: { text: 'จัดส่งแล้ว', variant: 'soft' },
  delivered: { text: 'ส่งถึงแล้ว', variant: 'success' },
  cancelled: { text: 'ยกเลิก', variant: 'danger' },
};

export default function PublicOrderPage() {
  const { token } = useParams<{ token: string }>();
  const [order, setOrder] = useState<PublicOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [linkedToLine, setLinkedToLine] = useState(false);
  // ผูกบัญชีแล้วแต่ยังไม่ได้แอดร้าน = แจ้งเตือนทุกอย่างจะหายเงียบ
  const [needsFriend, setNeedsFriend] = useState(false);
  const [copiedAccount, setCopiedAccount] = useState(false);
  const [copiedTracking, setCopiedTracking] = useState<string | null>(null);
  // กด "เสร็จสิ้น" นอกแอปไลน์ — ปิดแท็บให้ไม่ได้ เลยสลับไปหน้าจบแทน
  const [finished, setFinished] = useState(false);
  const addressRef = useRef<HTMLDivElement>(null);
  const finishRef = useRef<HTMLDivElement>(null);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  // ผู้รับที่เคยส่งไปแล้ว — กดเลือกทีเดียวได้ทั้งชื่อ เบอร์ ที่อยู่
  //
  // สามอย่างนี้เปลี่ยนพร้อมกันเสมอ (สั่งให้ตัวเอง vs สั่งให้แม่)
  // แยกให้เลือกทีละช่องจะได้ที่อยู่แม่คู่กับเบอร์ตัวเอง ซึ่งไม่มีใครต้องการ
  type PastRecipient = { name: string | null; phone: string | null; address: string };
  const [pastRecipients, setPastRecipients] = useState<PastRecipient[]>([]);

  const [uploading, setUploading] = useState(false);
  const [slipStatus, setSlipStatus] = useState<PublicOrder['slip_status']>(null);
  const [lineName, setLineName] = useState<string | null>(null);
  const [editingAddress, setEditingAddress] = useState(false);
  const lineUserIdRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;

    (async () => {
      const { data, error } = await supabase.rpc('get_public_order', { p_token: token });
      if (!active) return;

      if (error || !data) {
        setOrder(null);
        setLoading(false);
        return;
      }

      const o = data as PublicOrder;
      setOrder(o);
      // ยังไม่รู้ชื่อ LINE ตอนนี้ — เติมทีหลังหลังผูกบัญชีเสร็จ
      setName(nameSuggestion(o));
      setPhone(o.customer_phone || '');
      setAddress(o.customer_address || '');
      setSlipStatus(o.slip_status ?? null);
      setLineName(o.line_display_name ?? null);
      setLoading(false);

      // ถ้าเปิดในแอป LINE ให้ผูกบัญชีกับออเดอร์เงียบ ๆ
      // ลูกค้าจะได้รับอัปเดตพัสดุอัตโนมัติโดยไม่ต้องทำอะไรเพิ่ม
      // เปิดในเบราว์เซอร์ธรรมดาก็ข้ามไป หน้ายังใช้งานได้ครบ
      const profile = await getLineProfile();
      if (!active || !profile) return;
      lineUserIdRef.current = profile.userId;

      const { data: linked } = await supabase.rpc('link_order_line_user', {
        p_token: token,
        p_line_user_id: profile.userId,
        p_display_name: profile.displayName,
      });
      if (active && linked?.ok) {
        setLinkedToLine(true);
        // แสดงชื่อที่เพิ่งส่งไปเลย ไม่ต้องรอโหลดใบสรุปใหม่
        if (profile.displayName) setLineName(profile.displayName);

        // บิลเพิ่งผูกกับบัญชีนี้ — ต้องรู้ตรงนี้เลยว่า push ถึงเขาได้จริงไหม
        // เปิด LIFF ไม่ต้องเป็นเพื่อนก็เปิดได้ บิลจึงผูกกับบัญชีที่ส่งไม่ถึงได้
        // แล้วทุกฝ่ายเข้าใจว่าเรียบร้อยดี จนลูกค้าทักมาถามเองว่าของอยู่ไหน
        //
        // ไม่ await — คำตอบจะมาช้าหรือไม่มาก็ไม่ควรถ่วงใบสรุปทั้งหน้า
        getLineFriendship().then((isFriend) => {
          if (active && isFriend === false) setNeedsFriend(true);
        });

        // ตอนผูกบัญชี ฝั่ง DB อาจเติมชื่อ/เบอร์/ที่อยู่จากครั้งก่อนลงบิลให้
        // ต้องอ่านซ้ำ ไม่งั้นฟอร์มยังว่างทั้งที่ข้อมูลเข้าไปแล้ว
        const { data: refreshed } = await supabase.rpc('get_public_order', { p_token: token });
        if (!active || !refreshed) return;

        const r = refreshed as PublicOrder;
        setOrder(r);
        // เขียนเฉพาะช่องที่ยังว่าง เผื่อลูกค้าเริ่มพิมพ์ไปแล้วระหว่างรอ
        //
        // ชื่อ: ใช้ของในบิลได้เฉพาะตอนที่ลูกค้าเคยกรอกเอง
        // ร้านออกบิลตอนรู้จักลูกค้าแค่ชื่อในแชท บางทีใส่ชื่อคร่าว ๆ ไปก่อน
        // เอามาตั้งไว้ในช่องแล้วลูกค้ากดผ่าน จะได้ชื่อมั่ว ๆ ไปจ่าหน้ากล่อง
        setName((prev) => prev || nameSuggestion(r, profile.displayName));
        setPhone((prev) => prev || r.customer_phone || '');
        setAddress((prev) => prev || r.customer_address || '');

        // โหลดแยกและไม่ await รวมกับตัวหลัก — ล้มก็แค่ไม่มีปุ่มให้กด
        // ไม่ควรทำให้หน้าใบสรุปทั้งหน้าโหลดช้าหรือพัง
        supabase
          .rpc('get_past_recipients', { p_token: token })
          .then(({ data: past }) => {
            if (active && Array.isArray(past)) setPastRecipients(past as PastRecipient[]);
          });
      }
    })();

    return () => {
      active = false;
    };
  }, [token]);

  // กดเพิ่มเพื่อนแล้วกลับมา แถบต้องหายเอง ไม่ใช่ค้างอยู่จนกว่าจะปิดเปิดใหม่
  // ไม่งั้นลูกค้าที่ทำตามแล้วยังเห็นคำเตือนเดิม จะคิดว่ากดไม่ติดแล้วกดซ้ำไปเรื่อย ๆ
  useEffect(() => {
    if (!needsFriend) return;

    const recheck = () => {
      if (document.visibilityState !== 'visible') return;
      getLineFriendship().then((isFriend) => {
        if (isFriend === true) setNeedsFriend(false);
      });
    };

    document.addEventListener('visibilitychange', recheck);
    return () => document.removeEventListener('visibilitychange', recheck);
  }, [needsFriend]);

  // แก้ช่องไหนก็ตาม = ยังไม่ได้บันทึกของใหม่
  // ถ้าปล่อยให้ปุ่มค้างว่า "บันทึกแล้ว" ลูกค้าที่แก้ที่อยู่จะเชื่อว่าส่งไปแล้ว
  // ปิดหน้าไปเลย ที่อยู่ใหม่หายโดยไม่มีใครรู้
  const editField = (setter: (v: string) => void, value: string) => {
    setter(value);
    setSaved(false);
  };

  // กล่องท้ายหน้าเพิ่งเปลี่ยนเป็น "เรียบร้อยแล้ว" — ต้องพาสายตาลูกค้าไปเห็นเอง
  // ปุ่มที่เพิ่งกดอยู่กลางหน้า ถ้าไม่เลื่อนให้ก็ไม่มีอะไรบอกว่าครบทุกขั้นแล้ว
  const scrollToFinish = () => {
    setTimeout(() => finishRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 400);
  };

  // "เสร็จสิ้น" — ในแอปไลน์คือปิดใบสรุปกลับไปที่แชทร้าน
  // เปิดในเบราว์เซอร์ธรรมดาปิดแท็บให้ไม่ได้ เลยขึ้นหน้าจบแทน จะได้จบเหมือนกัน
  const finishOrder = async () => {
    if (await closeLiffWindow()) return;
    setFinished(true);
    window.scrollTo({ top: 0 });
  };

  const submitContact = async () => {
    const problem = validateShippingContact({ name, phone, address });
    if (problem) {
      toast.error(problem);
      return;
    }

    // เก็บเบอร์เป็นเลขล้วนขึ้นต้น 0 เสมอ ร้านจะได้ก็อปไปกรอกฟอร์มส่งพัสดุได้เลย
    const normalizedPhone = normalizeThaiPhone(phone) || phone;

    setSaving(true);
    const { data, error } = await supabase.rpc('submit_order_contact', {
      p_token: token,
      p_name: name,
      p_phone: normalizedPhone,
      p_address: address,
    });
    setSaving(false);

    if (error || !data?.ok) {
      const reason = data?.reason;
      const REASONS: Record<string, string> = {
        already_shipped: 'ออเดอร์นี้จัดส่งแล้ว ไม่สามารถแก้ที่อยู่ได้',
        too_long: 'ข้อมูลยาวเกินกำหนด',
        no_postcode: 'ที่อยู่ยังไม่มีรหัสไปรษณีย์ รบกวนใส่เลข 5 หลักด้วยครับ',
        address_too_short: 'ที่อยู่สั้นเกินไป รบกวนใส่ให้ครบถึงจังหวัดครับ',
        bad_phone: 'เบอร์โทรไม่ถูกต้อง กรอกเป็นเลข 10 หลัก เช่น 0812345678',
      };
      toast.error(REASONS[reason] || 'บันทึกไม่สำเร็จ กรุณาลองอีกครั้ง');
      return;
    }

    setSaved(true);
    // พับกลับไปเป็นแบบอ่านอย่างเดียว พร้อมค่าที่เพิ่งบันทึก
    // ไม่งั้นฟอร์มค้างเปิดอยู่ ดูเหมือนยังทำไม่เสร็จ
    setEditingAddress(false);
    setOrder((prev) =>
      prev
        ? { ...prev, customer_name: name, customer_phone: normalizedPhone, customer_address: address }
        : prev
    );
    toast.success('บันทึกที่อยู่เรียบร้อยแล้ว ขอบคุณครับ');

    // ที่อยู่เป็นขั้นสุดท้ายพอดี (จ่ายเงิน/ส่งสลิปไปแล้ว) — พาไปดูกล่องจบท้ายหน้า
    if (order?.payment_status === 'paid' || slipStatus === 'pending' || slipStatus === 'confirmed') {
      scrollToFinish();
    }
  };

  // อัปสลิปจากหน้านี้ — ต่างจากส่งเข้าไลน์ตรงที่รู้อยู่แล้วว่าเป็นบิลไหน
  // ไม่ต้องให้ร้านมานั่งจับคู่ทีหลัง
  const uploadSlip = async (file: File) => {
    // บัคเก็ตรับแค่ 3 ชนิดนี้ ดักตั้งแต่ตรงนี้จะได้บอกเหตุผลได้ชัดกว่า error จาก storage
    // iPhone บางรุ่นส่ง HEIC มา ถ้าเจอก็บอกให้ส่งทางไลน์แทน ไม่ปล่อยให้งง
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowed.includes(file.type)) {
      toast.error('รองรับเฉพาะไฟล์ JPG, PNG, WebP\nถ้าเป็นไฟล์แบบอื่น รบกวนถ่ายภาพหน้าจอแล้วส่งใหม่ครับ');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error('ไฟล์ใหญ่เกิน 5MB รบกวนถ่ายใหม่หรือย่อรูปก่อนครับ');
      return;
    }

    setUploading(true);
    const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
    const path = `p/${token}/${Date.now()}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from('slips')
      .upload(path, file, { contentType: file.type, upsert: false });

    if (uploadError) {
      setUploading(false);
      toast.error('อัปโหลดไม่สำเร็จ รบกวนลองใหม่อีกครั้ง หรือทักหาแอดมินได้เลยครับ');
      return;
    }

    const { data, error } = await supabase.rpc('submit_order_slip', {
      p_token: token,
      p_path: path,
      p_line_user_id: lineUserIdRef.current,
      p_image_hash: await fileHash(file),
    });
    setUploading(false);

    if (error || !data?.ok) {
      const reason = data?.reason;
      toast.error(
        reason === 'already_shipped'
          ? 'ออเดอร์นี้จัดส่งแล้ว ไม่ต้องส่งสลิปเพิ่มครับ'
          : reason === 'too_many'
            ? 'ส่งสลิปมาหลายใบแล้ว รอทางร้านตรวจสอบสักครู่นะครับ'
            : 'บันทึกสลิปไม่สำเร็จ รบกวนลองใหม่ หรือทักหาแอดมินได้เลยครับ'
      );
      return;
    }

    setSlipStatus('pending');
    toast.success('ได้รับสลิปแล้วครับ ทางร้านกำลังตรวจสอบ 🙏');

    // จ่ายเงินเสร็จลูกค้าถือว่าจบแล้ว ถ้ายังไม่มีที่อยู่ต้องพาไปตรงนั้นทันที
    // ไม่บล็อกการส่งสลิป แค่ไม่ปล่อยให้ปิดหน้าไปโดยที่ร้านไม่รู้จะส่งไปไหน
    if (!order?.customer_address?.trim()) {
      setTimeout(() => {
        addressRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        toast.warning('เหลืออีกขั้นเดียว', { description: 'กรอกที่อยู่จัดส่งให้ร้านด้วยนะครับ' });
      }, 600);
    } else {
      // ครบทุกขั้นแล้ว — พาไปที่ปุ่ม "เสร็จสิ้น" ท้ายหน้า
      scrollToFinish();
    }
  };

  // ลากเลือกตัวหนังสือในเบราว์เซอร์ของไลน์ทำยาก ต้องมีปุ่มให้กด
  const copyTracking = async (tracking: string) => {
    try {
      await navigator.clipboard.writeText(tracking);
      setCopiedTracking(tracking);
      toast.success('คัดลอกเลขพัสดุแล้ว');
      setTimeout(() => setCopiedTracking(null), 2000);
    } catch {
      toast.error('คัดลอกไม่สำเร็จ');
    }
  };

  const copyAccountNumber = async () => {
    const acc = order?.payment.account_number;
    if (!acc) return;
    try {
      await navigator.clipboard.writeText(acc.replace(/[-\s]/g, ''));
      setCopiedAccount(true);
      toast.success('คัดลอกเลขบัญชีแล้ว');
      setTimeout(() => setCopiedAccount(false), 2000);
    } catch {
      toast.error('คัดลอกไม่สำเร็จ');
    }
  };

  if (loading) {
    // หน้าแรกที่ลูกค้าเห็นหลังกดลิงก์จากไลน์ — ให้เจอโลโก้ร้าน ไม่ใช่วงกลมหมุน
    return <PageLoader className="min-h-[100dvh]" label="กำลังเปิดใบสรุป…" />;
  }

  if (!order) {
    return (
      <div className="flex min-h-[100dvh] flex-col items-center justify-center px-6 text-center">
        <img
          src="/logo.png"
          alt=""
          aria-hidden
          width={56}
          height={56}
          className="mb-4 size-14 rounded-full object-contain opacity-50"
        />
        <h1 className="text-lg font-semibold">ไม่พบใบสรุปนี้</h1>
        <p className="text-muted-foreground mt-2 text-sm">
          ลิงก์อาจไม่ถูกต้อง กรุณาสอบถามทางร้านอีกครั้ง
        </p>
      </div>
    );
  }

  // หน้าจบ — ปิดแท็บแทนลูกค้าไม่ได้ อย่างน้อยต้องมีจอที่บอกชัด ๆ ว่าจบแล้ว
  // ไม่ใช่ปล่อยให้ค้างอยู่หน้าใบสรุปแล้วเดาเองว่ายังเหลืออะไรอีกไหม
  if (finished) {
    return (
      <div className="flex min-h-[100dvh] flex-col items-center justify-center px-6 text-center">
        <div className="bg-success/15 mb-4 flex size-16 items-center justify-center rounded-full">
          <Check className="text-success size-8" />
        </div>
        <h1 className="text-lg font-semibold">ขอบคุณครับ 🙏</h1>
        <p className="text-muted-foreground mt-2 text-sm leading-relaxed">
          ร้านได้รับข้อมูลของบิล {order.order_number} ครบแล้ว
          <br />
          ปิดหน้านี้ได้เลย เมื่อจัดส่งทางร้านจะแจ้งเลขพัสดุให้ครับ
        </p>
        <div className="mt-6 flex w-full max-w-xs flex-col gap-2">
          <Button variant="line" size="lg" asChild>
            <a href={LINE_CHAT_URL}>
              <MessageCircle className="size-4" /> กลับไปที่แชทไลน์
            </a>
          </Button>
          <Button variant="ghost" onClick={() => setFinished(false)}>
            กลับไปดูใบสรุป
          </Button>
        </div>
      </div>
    );
  }

  const boxes = order.tracking_numbers?.length
    ? order.tracking_numbers
    : [order.tracking_number].filter(Boolean) as string[];
  const canEditAddress = order.status === 'pending';
  const hasSavedAddress = !!order.customer_address?.trim();
  const payment = PAYMENT_TEXT[order.payment_status] || PAYMENT_TEXT.unpaid;
  const status = STATUS_TEXT[order.status] || STATUS_TEXT.pending;

  // ลูกค้าเหลืออะไรต้องทำอีกไหม — ใช้คุมกล่องปิดท้าย
  // บิลที่จัดส่งแล้วถือว่าที่อยู่ครบแน่นอน ไม่งั้นร้านคงส่งไม่ได้
  const contactDone = hasSavedAddress || !canEditAddress;
  const slipSubmitted = slipStatus === 'pending' || slipStatus === 'confirmed';
  const slipPending = order.payment_status !== 'paid' && slipSubmitted;
  const paymentDone = order.payment_status === 'paid' || slipSubmitted;
  const allDone = contactDone && paymentDone;

  // ลูกค้าที่ยังไม่มีที่อยู่ต้องเจอช่องกรอกก่อนถึงจะสแกนจ่าย
  // เดิมจ่ายเงินอยู่บน พอโอนกับแนบสลิปเสร็จลูกค้าถือว่าจบแล้วและปิดหน้าไป
  // ร้านเลยได้เงินมาโดยไม่มีที่อยู่ส่ง ต้องไปตามทวงในแชท ซึ่งคือเรื่องที่หน้านี้ตั้งใจจะเลิกทำ
  // ลูกค้าเก่าที่มีที่อยู่แล้วไม่มีอะไรต้องกรอก จ่ายเงินขึ้นก่อนตามเดิม
  // สลิปถึงร้านแล้วไม่ต้องโชว์ QR กับเลขบัญชีอีก เหลือแค่บรรทัดยืนยัน
  // ของเดิมต้องเลื่อนผ่าน QR เต็มจอทุกครั้งที่เปิดใบสรุปกลับมาดูสถานะ
  const slipReceivedNote = (
    <div className="bg-success/10 flex items-start gap-2 rounded-xl px-4 py-3">
      <Receipt className="text-success mt-0.5 size-4 shrink-0" />
      <div>
        <p className="text-success text-sm font-medium">ได้รับสลิปแล้วครับ</p>
        <p className="text-success/80 text-xs">
          ทางร้านกำลังตรวจสอบ เมื่อยืนยันแล้วสถานะจะเปลี่ยนเป็น "ชำระเงินแล้ว"
        </p>
      </div>
    </div>
  );

  // บิลมัดจำ — รวมถึงบิลที่รวมจากใบที่จ่ายแล้วกับใบที่ยังไม่จ่าย — ต้องโอนแค่ส่วนที่เหลือ
  // เดิม QR ใส่ยอดเต็มทั้งบิล ลูกค้าที่สแกนตามจะโอนซ้ำส่วนที่จ่ายไปแล้ว
  const paidSoFar = order.paid_amount || 0;
  const amountDue = Math.max(0, (order.total_amount || 0) - paidSoFar);

  const paymentCard = order.payment_status !== 'paid' && (slipSubmitted ? slipReceivedNote : (
    <Card>
      <CardContent>
        <p className="text-muted-foreground mb-3 text-sm font-medium">ชำระเงิน</p>

        {paidSoFar > 0 && (
          <p className="text-muted-foreground mb-3 text-center text-sm">
            จ่ายแล้ว ฿{paidSoFar.toLocaleString()} · เหลือโอน{' '}
            <span className="text-foreground font-semibold">฿{amountDue.toLocaleString()}</span>
          </p>
        )}

        <PromptPayQR
          promptPayId={order.payment.promptpay_id}
          amount={amountDue}
          reference={order.order_number}
        />

        {order.payment.account_number && (
          <>
            <Separator className="my-4" />
            <div className="text-center text-sm">
              <p className="text-muted-foreground text-xs">หรือโอนเข้าบัญชี</p>
              <p className="mt-1 font-medium">{order.payment.bank_name}</p>
              <Button variant="ghost" className="mt-1 h-auto py-1.5" onClick={copyAccountNumber}>
                <span className="text-lg font-semibold tracking-wide tabular-nums">
                  {order.payment.account_number}
                </span>
                {copiedAccount ? (
                  <Check className="text-success size-4" />
                ) : (
                  <Copy className="text-muted-foreground size-4" />
                )}
              </Button>
              <p className="text-muted-foreground">{order.payment.account_name}</p>
            </div>
          </>
        )}

        <Separator className="my-4" />

        {/* แจ้งสลิป — ทำได้ 2 ทาง ตรงนี้กับส่งเข้าไลน์ ลงที่เดียวกัน */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            // เคลียร์ค่าทิ้งทุกครั้ง ไม่งั้นเลือกไฟล์เดิมซ้ำแล้ว onChange ไม่ยิง
            e.target.value = '';
            if (file) uploadSlip(file);
          }}
        />
        <Button
          size="lg"
          className="w-full"
          disabled={uploading}
          onClick={() => fileInputRef.current?.click()}
        >
          {uploading ? (
            <>
              <Loader2 className="size-4 animate-spin" /> กำลังส่งสลิป...
            </>
          ) : (
            <>
              <Upload className="size-4" />
              {slipStatus === 'rejected' ? 'ส่งสลิปใหม่อีกครั้ง' : 'แนบสลิปโอนเงิน'}
            </>
          )}
        </Button>
        {slipStatus === 'rejected' && (
          <div className="bg-warning/10 mt-3 rounded-xl px-3 py-2.5">
            <p className="text-warning text-xs font-medium">
              สลิปที่ส่งมาก่อนหน้านี้ตรวจสอบไม่ผ่าน
            </p>
            {/* บอกเหตุผลด้วย ไม่งั้นลูกค้าก็ส่งใบเดิมกลับมาอีก */}
            {order.slip_note && (
              <p className="text-warning/90 mt-0.5 text-xs">เหตุผล: {order.slip_note}</p>
            )}
            <p className="text-warning/90 mt-0.5 text-xs">รบกวนแนบใหม่อีกครั้งครับ 🙏</p>
          </div>
        )}
        <p className="text-muted-foreground mt-3 text-center text-xs">
          แนบที่นี่ทางเดียวนะครับ ระบบจะได้รู้ว่าเป็นของบิลไหนทันที 🙏
        </p>
      </CardContent>
    </Card>
  ));

  const addressCard = (
  <div ref={addressRef}>
  <Card>
    <CardContent>
      <p className="text-muted-foreground mb-3 text-sm font-medium">ที่อยู่จัดส่ง</p>

      {/* ชื่อ LINE ไม่ใช่ชื่อผู้รับ — โชว์ไว้ให้รู้ว่าร้านคุยกับบัญชีไหนอยู่ */}
      {lineName && (
        <div className="bg-muted/40 mb-3 flex items-center gap-2 rounded-lg px-3 py-2">
          <MessageCircle className="text-muted-foreground size-3.5 shrink-0" />
          <p className="text-muted-foreground text-xs">
            บัญชี LINE <span className="text-foreground font-medium">{lineName}</span>
          </p>
        </div>
      )}

      {!canEditAddress ? (
        <div className="space-y-1 text-sm">
          <p className="font-medium">{order.customer_name || lineName || '-'}</p>
          <p className="text-muted-foreground">{order.customer_phone || '-'}</p>
          <p className="text-muted-foreground leading-relaxed">{order.customer_address || '-'}</p>
          <p className="text-muted-foreground pt-2 text-xs">
            ออเดอร์จัดส่งแล้ว ไม่สามารถแก้ไขที่อยู่ได้
          </p>
        </div>
      ) : !editingAddress && hasSavedAddress ? (
        /* มีที่อยู่แล้ว — โชว์เฉย ๆ ไม่ต้องให้กรอกซ้ำ
           ฟอร์มเปล่าที่มีปุ่ม "ส่งที่อยู่" ค้างอยู่ทำให้เข้าใจว่ายังต้องทำอะไรอีก
           ทั้งที่จริงเหลือแค่แนบสลิป */
        <div className="space-y-3">
          <div className="space-y-1 text-sm">
            <p className="font-medium">{order.customer_name || lineName || '-'}</p>
            <p className="text-muted-foreground">{order.customer_phone || '-'}</p>
            <p className="text-muted-foreground leading-relaxed">{order.customer_address}</p>
          </div>

          <div className="bg-success/10 flex items-start gap-2 rounded-xl px-3 py-2.5">
            <Check className="text-success mt-0.5 size-4 shrink-0" />
            <p className="text-success text-xs leading-relaxed">ร้านได้รับที่อยู่แล้ว ไม่ต้องส่งซ้ำครับ</p>
          </div>

          <Button variant="outline" className="w-full" onClick={() => setEditingAddress(true)}>
            <Pencil className="size-4" /> แก้ไขที่อยู่
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="p-name">ชื่อผู้รับ</Label>
            <Input
              id="p-name"
              value={name}
              onChange={(e) => editField(setName, e.target.value)}
              placeholder="ชื่อ-นามสกุล สำหรับจ่าหน้ากล่อง"
            />
            {/* ช่องนี้ตั้งต้นด้วยชื่อ LINE ซึ่งมักเป็นชื่อเล่น
                บอกไว้กันลูกค้าปล่อยผ่านแล้วกล่องมาถึงพร้อมชื่อ "🐻หมีน้อย" */}
            {name && name === lineName && (
              <p className="text-muted-foreground text-xs">
                ดึงมาจากชื่อ LINE รบกวนแก้เป็นชื่อจริงถ้าไม่ตรงครับ
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="p-phone">เบอร์โทรศัพท์</Label>
            <Input
              id="p-phone"
              type="tel"
              inputMode="tel"
              value={phone}
              onChange={(e) => editField(setPhone, e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="p-address">ที่อยู่</Label>
            {/* ที่อยู่ที่เคยใช้ — ซ่อนตัวที่ตรงกับในช่องอยู่แล้ว จะได้ไม่มีปุ่มที่กดแล้วไม่เกิดอะไร
                เคสหลักคือคนที่สลับส่งบ้านตัวเองกับบ้านแม่ ต้องพิมพ์ใหม่ทุกรอบ */}
            {pastRecipients.filter((r) => r.address !== address.trim()).length > 0 && (
              <div className="space-y-1.5">
                <p className="text-muted-foreground text-xs">เคยส่งไปที่ — กดเพื่อใส่ทั้งชุด</p>
                <div className="flex flex-col gap-1.5">
                  {pastRecipients
                    .filter((r) => r.address !== address.trim())
                    .map((r) => (
                      <button
                        key={r.address}
                        type="button"
                        onClick={() => {
                          // เติมทั้งชุด แต่ไม่ล้างของเดิมทิ้งถ้าชุดเก่าไม่มีค่านั้น
                          if (r.name) editField(setName, r.name);
                          if (r.phone) editField(setPhone, r.phone);
                          editField(setAddress, r.address);
                        }}
                        className="bg-muted/50 hover:bg-accent rounded-lg border px-3 py-2 text-left"
                      >
                        {(r.name || r.phone) && (
                          <p className="text-sm font-medium">
                            {[r.name, r.phone].filter(Boolean).join(' · ')}
                          </p>
                        )}
                        <p className="text-muted-foreground text-sm leading-relaxed">{r.address}</p>
                      </button>
                    ))}
                </div>
              </div>
            )}

            <Textarea
              id="p-address"
              rows={4}
              value={address}
              onChange={(e) => editField(setAddress, e.target.value)}
              placeholder="บ้านเลขที่ ถนน ตำบล อำเภอ จังหวัด รหัสไปรษณีย์"
            />
            <p className="text-muted-foreground text-xs">
              อย่าลืมรหัสไปรษณีย์ 5 หลัก ไม่งั้นทางร้านส่งของไม่ได้ครับ
            </p>
          </div>
          <Button size="lg" className="w-full" onClick={submitContact} disabled={saving}>
            {saving ? (
              <Loader2 className="size-4 animate-spin" />
            ) : saved ? (
              <>
                <Check className="size-4" /> บันทึกแล้ว
              </>
            ) : (
              <>
                <Send className="size-4" />
                {/* บิลที่มีที่อยู่อยู่แล้ว = กำลังแก้ ไม่ใช่ส่งครั้งแรก */}
                {order.customer_address ? 'บันทึกที่อยู่ใหม่' : 'ส่งที่อยู่ให้ร้าน'}
              </>
            )}
          </Button>
          {saved && (
            <p className="text-success text-center text-xs font-medium">
              ร้านได้รับที่อยู่แล้ว แก้ไขเพิ่มได้จนกว่าจะจัดส่ง
            </p>
          )}
        </div>
      )}
    </CardContent>
  </Card>
  </div>
  );

  // ── กล่องสถานะ อยู่ใต้บิล เหนือกล่องที่ต้องลงมือทำ ──
  // เดิมพอกรอกที่อยู่กับแนบสลิปครบแล้ว หน้านี้ก็เงียบไปเฉย ๆ ไม่มีอะไรบอกว่าจบแล้ว
  // ลูกค้าเลยค้างอยู่หน้าใบสรุปแล้วทักมาถามในแชทว่า "ต้องกดอะไรต่อ"
  //
  // ต้องอยู่เหนืองาน ไม่ใช่ท้ายหน้า — คนที่ยังไม่รู้ว่าต้องทำอะไรจะได้เห็นตั้งแต่แรก
  // ไม่ต้องเลื่อนผ่าน QR กับฟอร์มไปจนสุดหน้าถึงจะรู้ว่าตัวเองเหลืออะไร
  // ด้วยเหตุผลเดียวกัน คำใบ้แต่ละขั้นห้ามอ้าง "ด้านบน/ด้านล่าง" เพราะกล่องที่อยู่
  // กับกล่องจ่ายเงินสลับที่กันได้ ตามว่าบิลนั้นมีที่อยู่มาแล้วหรือยัง
  //
  // บิลที่ยกเลิกแล้วไม่ต้องมีขั้นตอนอะไรให้ทำ ข้ามไปเลย
  const steps = [
    {
      done: contactDone,
      label: 'ส่งที่อยู่ให้ร้าน',
      hint: contactDone ? 'ร้านได้รับที่อยู่แล้ว' : 'กรอกชื่อ เบอร์ และที่อยู่ให้ร้าน',
    },
    {
      done: paymentDone,
      label: 'ชำระเงินและแนบสลิป',
      hint:
        order.payment_status === 'paid'
          ? 'ร้านยืนยันการชำระเงินแล้ว'
          : slipStatus === 'pending'
            ? 'ได้รับสลิปแล้ว รอทางร้านตรวจสอบ'
            : slipStatus === 'rejected'
              ? 'สลิปใบก่อนตรวจสอบไม่ผ่าน รบกวนแนบใหม่'
              : 'สแกน QR จ่ายเงิน แล้วกดแนบสลิป',
    },
  ];

  const finishCard = order.status !== 'cancelled' && (
    <div ref={finishRef}>
      <Card className={allDone ? 'border-success/40 bg-success/5' : undefined}>
        <CardContent>
          {allDone ? (
            // จบแล้วไม่ต้องไล่เช็กลิสต์ให้อ่านซ้ำ เหลือประโยคเดียวกับปุ่มก็พอ
            <div className="text-center">
              <div className="bg-success/15 mx-auto mb-3 flex size-12 items-center justify-center rounded-full">
                <Check className="text-success size-6" />
              </div>
              <p className="font-semibold">เรียบร้อยแล้วครับ</p>
              <p className="text-muted-foreground mt-1 text-sm leading-relaxed">
                {order.payment_status === 'paid'
                  ? 'ร้านยืนยันการชำระเงินแล้ว ไม่ต้องทำอะไรต่อ'
                  : 'ร้านได้รับที่อยู่และสลิปแล้ว ไม่ต้องทำอะไรต่อ'}
              </p>
              <Button variant="success" size="lg" className="mt-4 w-full" onClick={finishOrder}>
                <Check className="size-4" /> เสร็จสิ้น
              </Button>
              {/* ไม่ได้แอดร้านไว้ = ไม่มีใครแจ้งอะไรให้ได้ หน้านี้เองก็ไม่รู้สถานะพัสดุ
                  รู้แค่เลข — เดิมเขียนว่า "กลับมาดูสถานะได้ตลอด" ซึ่งทำให้ไม่ได้ */}
              <p className="text-muted-foreground mt-2 text-xs">
                {linkedToLine
                  ? 'เมื่อจัดส่ง ระบบจะแจ้งเลขพัสดุให้ทางไลน์อัตโนมัติ'
                  : 'เปิดลิงก์นี้กลับมาดูเลขพัสดุได้ตลอดครับ แอดร้านไว้จะแจ้งให้อัตโนมัติ'}
              </p>
            </div>
          ) : (
            <>
              <p className="text-muted-foreground text-sm font-medium">
                เหลืออีก {steps.filter((step) => !step.done).length} ขั้นตอน
              </p>
              <div className="mt-3 space-y-2.5">
                {steps.map((step, i) => (
                  <div key={step.label} className="flex items-start gap-2.5">
                    <span
                      className={cn(
                        'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold',
                        step.done
                          ? 'bg-success text-success-foreground'
                          : 'border-muted-foreground/40 text-muted-foreground border'
                      )}
                    >
                      {step.done ? <Check className="size-3" /> : i + 1}
                    </span>
                    <div className="min-w-0">
                      <p className={cn('text-sm font-medium', !step.done && 'text-muted-foreground')}>
                        {step.label}
                      </p>
                      <p className="text-muted-foreground text-xs leading-relaxed">{step.hint}</p>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );

  return (
    <div className="min-h-[100dvh] px-4 pt-safe pb-10">
      <div className="mx-auto max-w-md space-y-3 py-5">
        {/* หัวใบสรุป */}
        <Card>
          <CardContent className="text-center">
            {/* โลโก้ร้านจริง — หน้านี้ลูกค้าเปิดจากไลน์ ต้องรู้ทันทีว่าเป็นร้านไหน */}
            <img
              src="/logo.png"
              alt=""
              aria-hidden
              width={48}
              height={48}
              className="mx-auto mb-3 size-12 rounded-full object-contain"
            />
            <h1 className="text-lg font-semibold">ใบสรุปรายการสั่งซื้อ</h1>
            <p className="text-primary mt-0.5 text-sm font-medium">{order.order_number}</p>
            <p className="text-muted-foreground mt-1 text-xs">
              {new Date(order.created_at).toLocaleString('th-TH', {
                dateStyle: 'long',
                timeStyle: 'short',
              })}
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              {/* สถานะกลางระหว่างรอชำระกับชำระแล้ว — ขึ้นแทนป้าย "รอชำระเงิน" ไปเลย
                  สองป้ายพร้อมกันอ่านแล้วขัดกันเอง ทั้งที่พูดเรื่องเดียวกัน

                  ยกเลิกแล้วก็ไม่มีอะไรต้องจ่าย ป้ายนี้คู่กับป้าย "ยกเลิก" ก็ขัดกันเหมือนกัน
                  และชวนให้ลูกค้าที่เปิดลิงก์เก่าโอนเงินเข้าบิลที่ถูกรวมไปแล้ว
                  (การ์ดชำระเงินซ่อนไว้อยู่แล้วข้างล่าง ป้ายนี้ตกหล่นไปอันเดียว) */}
              {order.status !== 'cancelled' && (
                <Badge variant={slipPending ? 'soft' : payment.variant}>
                  {slipPending ? 'ได้รับสลิปแล้ว · รอตรวจสอบ' : payment.text}
                </Badge>
              )}
              <Badge variant={status.variant}>{status.text}</Badge>
            </div>
            {/* บิลเดียวอาจแยกส่งหลายกล่อง ติดเลขกำกับไว้เฉพาะตอนมีมากกว่าหนึ่ง
                กล่องเดียวแล้วขึ้น "กล่อง 1" อ่านแล้วชวนให้หากล่องสองที่ไม่มีอยู่ */}
            {boxes.length > 0 && (
              <div className="mt-3 flex flex-col items-center gap-0.5">
                {boxes.map((box, i) => (
                  <button
                    key={box}
                    type="button"
                    onClick={() => copyTracking(box)}
                    className="hover:bg-muted flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm font-medium"
                  >
                    📦 {boxes.length > 1 ? `กล่อง ${i + 1}` : 'เลขพัสดุ'} {box}
                    {copiedTracking === box ? (
                      <Check className="text-success size-3.5" />
                    ) : (
                      <Copy className="text-muted-foreground size-3.5" />
                    )}
                  </button>
                ))}
                {/* เลขพัสดุเฉย ๆ ไม่ได้บอกว่าของอยู่ไหน และหน้านี้ก็ไม่รู้สถานะจริง
                    (บอทเป็นคนถือ token ไปรษณีย์ หน้าเว็บถามเองไม่ได้)

                    เว็บไปรษณีย์รับเลขทาง ?trackNumber= แล้วค้นให้เลย ไม่ต้องล็อกอิน
                    และรับได้ถึง 10 เลขคั่นด้วย comma — บิลหลายกล่องจึงดูได้ในลิงก์เดียว

                    สำคัญกับลูกค้าที่ยังไม่ได้แอดร้าน เพราะปุ่ม "พัสดุของฉัน" ในไลน์
                    ก็ใช้ไม่ได้ ก่อนหน้านี้เขาจึงไม่มีทางรู้สถานะเลยนอกจากก๊อปเลขไปค้นเอง */}
                <a
                  href={`https://track.thailandpost.co.th/?trackNumber=${boxes.join(',')}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-primary mt-1 flex items-center gap-1.5 text-sm font-medium"
                >
                  เช็คสถานะที่เว็บไปรษณีย์ไทย
                  <ExternalLink className="size-3.5" />
                </a>
              </div>
            )}
          </CardContent>
        </Card>

        {/* ยังไม่ได้แอดร้าน — วางไว้ใต้หัวใบสรุปเลย เพราะทุกอย่างที่เหลือบนหน้านี้
            (ยืนยันรับเงิน · สถานะพัสดุ) ส่งถึงเขาไม่ได้จนกว่าจะกดปุ่มนี้ */}
        {needsFriend && (
          <Card className="border-warning/30 bg-warning/5">
            <CardContent className="space-y-3">
              <div className="flex items-start gap-2">
                <MessageCircle className="text-warning mt-0.5 size-5 shrink-0" />
                <div>
                  <p className="text-sm font-medium">ยังไม่ได้เพิ่มร้านเป็นเพื่อน</p>
                  <p className="text-muted-foreground mt-0.5 text-xs">
                    แจ้งเตือนสถานะพัสดุและการยืนยันรับเงินจะส่งไปไม่ถึงครับ
                  </p>
                </div>
              </div>
              <Button asChild size="sm" className="w-full">
                <a href={OA_ADD_FRIEND_URL}>เพิ่ม {FARM.name} เป็นเพื่อน</a>
              </Button>
            </CardContent>
          </Card>
        )}

        {/* รายการ */}
        <Card>
          <CardContent>
            <p className="text-muted-foreground mb-3 text-sm font-medium">รายการ</p>
            <div className="space-y-2.5">
              {order.items?.map((item, i) => {
                // ของแถมล้วนขึ้น "฿0" อ่านเหมือนร้านลืมใส่ราคา ไม่ใช่เหมือนของแถม
                // ข้อความในไลน์ของบิลเดียวกันเขียนว่า "แถมฟรี" อยู่แล้ว ต้องพูดตรงกัน
                const free = item.freeQty || 0;
                const allFree = free >= item.quantity;
                const paidQty = item.quantity - free;
                const amount =
                  item.price * Math.max(0, paidQty) - (item.discount || 0);

                return (
                  <div key={i} className="flex items-start justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <p className="leading-snug font-medium">
                        {allFree ? '🎁 ' : ''}
                        {item.kind === 'food' ? '🍤 ' : ''}
                        {item.breedName}{' '}
                        {item.kind !== 'food' && item.gender ? GENDER_LABEL[item.gender] : ''}
                      </p>
                      <p className="text-muted-foreground text-xs">
                        {item.quantity}{' '}
                        {item.kind === 'food' ? 'ชิ้น' : TYPE_LABEL[item.type] || item.type}
                        {/* แถมบางส่วนต้องบอกว่าจ่ายกี่ตัว ไม่งั้นราคากับจำนวนดูไม่สัมพันธ์กัน */}
                        {free > 0 && !allFree ? ` (ซื้อ ${paidQty} + แถม ${free})` : ''}
                      </p>
                    </div>
                    {allFree ? (
                      <span className="text-success shrink-0 font-semibold">แถมฟรี</span>
                    ) : (
                      <span className="shrink-0 font-semibold tabular-nums">
                        ฿{amount.toLocaleString()}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            <Separator className="my-4" />

            <div className="space-y-1.5 text-sm">
              <div className="text-muted-foreground flex justify-between">
                <span>จำนวนปลา</span>
                <span className="text-foreground font-medium">{order.total_fish} ตัว</span>
              </div>
              <div className="text-muted-foreground flex justify-between">
                <span>ค่าจัดส่ง</span>
                {/* ร้านยกค่าส่งให้ — เขียนว่า "ฟรี" ตรง ๆ ดีกว่าโชว์ ฿0 เฉย ๆ */}
                {order.shipping_fee ? (
                  <span className="text-foreground font-medium tabular-nums">
                    ฿{order.shipping_fee.toLocaleString()}
                  </span>
                ) : (
                  <span className="text-success font-medium">ฟรี</span>
                )}
              </div>
              {order.discount > 0 && (
                <div className="text-warning flex justify-between">
                  <span>ส่วนลด</span>
                  <span className="font-medium tabular-nums">-฿{order.discount.toLocaleString()}</span>
                </div>
              )}
              <Separator className="my-2" />
              <div className="flex items-center justify-between">
                <span className="font-medium">ยอดรวม</span>
                <span className="text-primary text-2xl font-semibold tabular-nums">
                  ฿{(order.total_amount || 0).toLocaleString()}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>

        {finishCard}

        {order.status === 'cancelled' ? (
          // บิลที่ยกเลิก (รวมถึงใบที่ถูกรวมเข้าบิลอื่น) ไม่มีอะไรต้องทำ
          // เดิมยังโชว์ QR ให้โอน กับกล่องที่อยู่ที่เขียนว่า "ออเดอร์จัดส่งแล้ว" ซึ่งไม่จริงทั้งคู่
          // ลูกค้าที่เปิดลิงก์เก่าอาจโอนเงินเข้าบิลที่ไม่มีแล้ว — ใบที่ถูกรวม หมายเหตุด้านล่างบอกเลขบิลใหม่
          <Card>
            <CardContent>
              <p className="text-sm font-medium">บิลนี้ถูกยกเลิกแล้ว ไม่ต้องชำระเงิน</p>
              {/* ใบที่ถูกรวม บรรทัดแรกของหมายเหตุคือ "รวมเข้าบิล Bxxxx แล้ว"
                  ซึ่งเป็นสิ่งเดียวที่ลูกค้าอยากรู้ตรงนี้ — ของเดิมอยู่ท้ายหน้า
                  ต้องเลื่อนผ่านรายการทั้งใบถึงจะเจอว่าไปต่อที่ไหน
                  (หมายเหตุเต็มยังขึ้นท้ายหน้าตามเดิม ไม่ได้ซ่อนอะไรเพิ่ม) */}
              {order.note?.trim() && (
                <p className="text-muted-foreground mt-1 text-sm">
                  {order.note.trim().split('\n')[0]}
                </p>
              )}
            </CardContent>
          </Card>
        ) : hasSavedAddress ? (
          <>
            {paymentCard}
            {addressCard}
          </>
        ) : (
          <>
            {addressCard}
            {paymentCard}
          </>
        )}

        {order.note && (
          <Card>
            <CardContent>
              <p className="text-muted-foreground mb-2 text-sm font-medium">หมายเหตุ</p>
              <p className="text-sm">{order.note}</p>
            </CardContent>
          </Card>
        )}

        <p className="text-muted-foreground/60 py-4 text-center text-xs">บ้านหมีมีปลานะ</p>
      </div>
    </div>
  );
}
