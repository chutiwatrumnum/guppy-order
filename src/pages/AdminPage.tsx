import { useState, useEffect, useMemo, useRef } from 'react';
import {
  Bell,
  BellOff,
  Check,
  AlertTriangle,
  Users,
  ChevronDown,
  PackageCheck,
  Merge,
  ClipboardList,
  Copy,
  Edit2,
  HeartCrack,
  Loader2,
  MapPinOff,
  Plus,
  Receipt,
  RefreshCw,
  Save,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import { buildOrderMessage, buildOrderLinkMessage, buildShippingNotice, calculateItemTotal } from '@/utils/message';
import { getLiffOrderUrl } from '@/utils/liff';
import { getPublicOrderUrl } from '@/utils/publicUrl';
import { groupByPerson } from '@/utils/person';
import type { OrderItem, SavedOrder, Breed, OrderStatus, PaymentStatus } from '@/types';
import Layout from './Layout';
import PendingSlips from '@/components/PendingSlips';
import ClaimsPanel, { fetchClaims } from '@/components/ClaimsPanel';
import FailedNotifications from '@/components/FailedNotifications';
import { PageHeader } from '@/components/PageHeader';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Separator } from '@/components/ui/separator';
import { SearchInput } from '@/components/ui/search-input';
import { EmptyState } from '@/components/ui/empty-state';
import { PageLoader } from '@/components/ui/page-loader';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  ResponsiveModal,
  ResponsiveModalBody,
  ResponsiveModalContent,
  ResponsiveModalFooter,
  ResponsiveModalHeader,
  ResponsiveModalTitle,
} from '@/components/ui/responsive-modal';

type BadgeVariant = React.ComponentProps<typeof Badge>['variant'];

/**
 * จำนวนปลาจริงในบิล — คู่นับ 2 ชุดนับ 3 และ "ไม่นับอาหาร"
 *
 * คำนวณสดจากรายการแทนการอ่านคอลัมน์ total_fish เพราะบิลที่เคยผ่านหน้าแก้ไข
 * ก่อนแก้บั๊กนี้ ถูกบันทึกจำนวนปลารวมอาหารไปด้วย ตัวเลขในฐานข้อมูลจึงเชื่อไม่ได้
 */
const fishCountOf = (items: OrderItem[] = []) =>
  items.reduce((sum, item) => {
    if (item.kind === 'food') return sum;
    return sum + item.quantity * (item.type === 'piece' ? 1 : item.type === 'pair' ? 2 : 3);
  }, 0);

const STATUS_META: Record<OrderStatus, { label: string; variant: BadgeVariant }> = {
  pending: { label: '📦 รอส่ง', variant: 'warning' },
  shipped: { label: '🚚 ส่งแล้ว', variant: 'soft' },
  delivered: { label: '✅ ถึงแล้ว', variant: 'success' },
  cancelled: { label: '✖ ยกเลิก', variant: 'muted' },
};

const PAYMENT_META: Record<PaymentStatus, { label: string; variant: BadgeVariant }> = {
  unpaid: { label: '⏳ ยังไม่จ่าย', variant: 'danger' },
  deposit: { label: '💵 มัดจำ', variant: 'warning' },
  paid: { label: '💰 จ่ายแล้ว', variant: 'success' },
};

const PERIODS = [
  { key: 'today', label: 'วันนี้' },
  { key: 'week', label: '7 วัน' },
  { key: 'month', label: 'เดือนนี้' },
  { key: 'year', label: 'ปีนี้' },
  { key: 'custom', label: 'เลือกวัน' },
] as const;

const PAYMENT_FILTERS = [
  { key: 'all', label: 'ทั้งหมด' },
  { key: 'unpaid', label: '⏳ ยังไม่จ่าย' },
  { key: 'deposit', label: '💵 มัดจำ' },
  { key: 'paid', label: '💰 จ่ายแล้ว' },
] as const;

// สถานะการส่ง — แยกแถวจากสถานะเงิน เพราะเป็นคนละคำถาม
// ("ใครยังไม่จ่าย" กับ "อะไรยังไม่ถึง" ตอบคนละเรื่อง และมักดูพร้อมกัน)
const SHIP_FILTERS = [
  { key: 'all', label: 'ทุกสถานะ' },
  { key: 'pending', label: '📦 รอส่ง' },
  { key: 'shipped', label: '🚚 ส่งแล้ว' },
  { key: 'delivered', label: '✅ ถึงแล้ว' },
  { key: 'cancelled', label: '✖ ยกเลิก' },
] as const;

/** ตัวเลขสรุปหนึ่งช่องบนหน้าแดชบอร์ด */
function Stat({
  label,
  value,
  hint,
  accent,
}: {
  label: string;
  value: string | number;
  hint?: string;
  accent?: 'primary' | 'success' | 'warning' | 'destructive';
}) {
  return (
    <Card className="gap-0 py-0">
      <CardContent className="px-3.5 py-3">
        <p className="text-muted-foreground text-xs">{label}</p>
        <p
          className={cn(
            'mt-1 text-xl font-semibold tabular-nums sm:text-2xl',
            accent === 'primary' && 'text-primary',
            accent === 'success' && 'text-success',
            accent === 'warning' && 'text-warning',
            accent === 'destructive' && 'text-destructive'
          )}
        >
          {value}
        </p>
        {hint && <p className="text-muted-foreground mt-0.5 text-xs">{hint}</p>}
      </CardContent>
    </Card>
  );
}

// บิลที่ยังไม่ถึงมือแต่อยู่นอกช่วงวันที่ที่เลือก — เก็บแค่พอจับคู่ลูกค้าและรวมกล่อง
type OpenBill = Pick<
  SavedOrder,
  'id' | 'created_at' | 'orderNumber' | 'status' | 'trackingNumber' | 'customerId' | 'customerPhone' | 'lineUserId'
>;

/** "8 ก.ย." — พอให้รู้ว่าบิลอยู่วันไหน โดยไม่กินที่บนการ์ด */
const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });

// รวมบิลได้เฉพาะบิลที่ออกภายในกี่วัน — ร้านกำหนดไว้ 7 วัน
// ต้องตรงกับ interval ใน merge_orders ไม่งั้นปุ่มขึ้นแต่กดแล้วฐานข้อมูลไม่ยอม
const MERGE_WINDOW_DAYS = 7;

/**
 * บัญชี LINE ที่เคยทักมาหา OA — รายชื่อให้ร้านเลือกตอนผูกเข้ากับบิล
 *
 * ไม่ใช่ลูกค้า: คนที่ทักมาถามเฉย ๆ ไม่เคยซื้อก็อยู่ในนี้
 * และคนที่ซื้อแต่ไม่เคยทักก็ไม่อยู่ เพราะ LINE ไม่ให้ดึงรายชื่อเพื่อนย้อนหลัง
 */
type LineContact = {
  lineUserId: string;
  displayName: string | null;
  pictureUrl: string | null;
  lastMessageAt: string;
};

/**
 * "5 นาทีที่แล้ว" — ใช้ตอนเรียงบัญชี LINE ให้ร้านเลือก
 *
 * วันที่เต็มอ่านแล้วต้องคิดต่อว่านานแค่ไหน ซึ่งคือสิ่งเดียวที่ร้านอยากรู้ตรงนี้
 * (ร้านกำลังเปิดแชทคนนั้นค้างอยู่ คนที่ทักมาเมื่อกี้คือคนที่ใช่)
 */
const sinceText = (iso: string) => {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'เมื่อสักครู่';
  if (mins < 60) return `${mins} นาทีที่แล้ว`;
  if (mins < 1440) return `${Math.floor(mins / 60)} ชม. ที่แล้ว`;
  const days = Math.floor(mins / 1440);
  return days < 30 ? `${days} วันที่แล้ว` : shortDate(iso);
};

/** ผลจาก merge_orders — ตัวเลขชุดเดียวกันทั้งตอนดูก่อนกดและตอนบันทึกจริง */
type MergeResult = {
  ok: boolean;
  reason?: string;
  order_number?: string;
  merged?: string[];
  items?: number;
  total_fish?: number;
  shipping_fee?: number;
  discount?: number;
  total_amount?: number;
  paid_amount?: number;
  payment_status?: PaymentStatus;
  overpaid?: number;
};

// เหตุผลที่ฐานข้อมูลไม่ยอมรวม — บอกเป็นสิ่งที่ร้านต้องทำต่อ ไม่ใช่รหัส error
const MERGE_BLOCKED: Record<string, string> = {
  not_pending: 'รวมได้เฉพาะบิลที่ยังรอส่งและยังไม่มีเลขพัสดุ',
  too_old: `รวมได้เฉพาะบิลที่ออกภายใน ${MERGE_WINDOW_DAYS} วัน`,
  pending_slips: 'มีสลิปรอตรวจอยู่ — ยืนยันหรือปฏิเสธในแท็บสลิปก่อน แล้วค่อยรวม',
  different_accounts: 'บิลเหล่านี้รับเงินเข้าคนละบัญชี รวมแล้วยอดแยกรายบัญชีจะผิด',
  not_found: 'ไม่พบบิล — กดรีเฟรชแล้วลองใหม่',
  bad_input: 'เลือกบิลที่จะรวมไม่ถูกต้อง — กดรีเฟรชแล้วลองใหม่',
};

const mergeErrorText = (error: { code?: string } | null, result: MergeResult | null) =>
  // ยังไม่ได้รัน SQL ฟังก์ชันจะไม่มีอยู่ — บอกให้ชัด ไม่งั้นดูเหมือนปุ่มพังเฉย ๆ
  error?.code === 'PGRST202'
    ? 'ยังไม่ได้รัน SQL ของปุ่มรวมบิล (20260914120000_merge_orders.sql)'
    : error
      ? 'เช็คบิลไม่สำเร็จ ลองใหม่อีกครั้ง'
      : (MERGE_BLOCKED[result?.reason ?? ''] ?? 'รวมบิลนี้ไม่ได้');

export default function AdminPage() {
  const { user } = useAuth();
  // State
  const [allOrders, setAllOrders] = useState<SavedOrder[]>([]);
  // บิลที่ยังไม่ถึงมือนอกช่วงวันที่ — ดู "วันนี้" อยู่ก็ยังต้องรู้ว่าลูกค้ามีบิลค้างจากเมื่อวาน
  const [openBillsElsewhere, setOpenBillsElsewhere] = useState<OpenBill[]>([]);
  const [breeds, setBreeds] = useState<Breed[]>([]);
  const [bankInfo, setBankInfo] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [adminView, setAdminView] = useState<'orders' | 'dashboard' | 'slips'>('orders');
  const [reportPeriod, setReportPeriod] = useState<'today' | 'week' | 'month' | 'year' | 'custom'>(
    'today'
  );
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<'all' | PaymentStatus>('all');
  const [shipFilter, setShipFilter] = useState<'all' | OrderStatus>('all');
  // สลิปที่ยืนยันแล้ว แมปด้วย order_id เพื่อโชว์ปุ่มดูสลิปในบิล
  const [orderSlips, setOrderSlips] = useState<
    Record<string, { image_path: string; reviewed_by: string | null; reviewed_at: string | null }>
  >({});
  const [slipModalUrl, setSlipModalUrl] = useState<string | null>(null);
  // จำนวนสลิปที่รอกดยืนยัน ไว้ขึ้นตัวเลขบนแท็บ
  // นับแยกจาก PendingSlips เพราะ Radix ถอดคอมโพเนนต์ในแท็บที่ไม่ได้เปิดออกจาก DOM
  // ถ้าไปพึ่งค่าจากในนั้น ตัวเลขจะไม่ขึ้นเลยจนกว่าจะกดเข้าแท็บสลิปก่อน — ซึ่งกลับหัวกลับหาง
  const [pendingSlipCount, setPendingSlipCount] = useState(0);
  // บัญชีที่ใช้รับเงินอยู่ — ตราลงบิลตอนกดว่าได้รับเงินแล้ว
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  // บัญชีทั้งหมด ไว้ใส่เลขบัญชีที่ถูกใบลงในข้อความที่ก๊อปให้ลูกค้า
  const [payAccounts, setPayAccounts] = useState<
    { id: string; bank_name: string; account_number: string | null; account_name: string | null }[]
  >([]);
  const [copiedAddressId, setCopiedAddressId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [missingAddressOnly, setMissingAddressOnly] = useState(false);
  const [orderToDelete, setOrderToDelete] = useState<SavedOrder | null>(null);
  const [orderToUnlink, setOrderToUnlink] = useState<SavedOrder | null>(null);
  // ผูกบัญชี LINE ให้บิลเอง โดยเลือกจากคนที่เคยทักมาหา OA
  const [orderToBind, setOrderToBind] = useState<SavedOrder | null>(null);
  const [contacts, setContacts] = useState<LineContact[]>([]);
  const [contactSearch, setContactSearch] = useState('');
  const [loadingContacts, setLoadingContacts] = useState(false);
  const [bindingId, setBindingId] = useState<string | null>(null);
  // ปุ่มส่งเลขพัสดุซ้ำของบิลไหนกำลังทำงานอยู่
  const [addingBoxFor, setAddingBoxFor] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [mergingId, setMergingId] = useState<string | null>(null);
  // รวมบิล — ใบที่จะเหลืออยู่ ใบที่จะถูกรวมเข้ามา และตัวเลขที่ฐานข้อมูลคำนวณให้ดูก่อนกดยืนยัน
  const [mergeBills, setMergeBills] = useState<{
    order: SavedOrder;
    mates: OpenBill[];
    preview: MergeResult | null;
    error: string | null;
  } | null>(null);
  const [mergingBills, setMergingBills] = useState(false);
  // เวลาที่เพิ่งส่งข้อความ "จัดส่งแล้ว" ของแต่ละบิล
  //
  // กดปุ่ม "ส่งซ้ำ" ตอนที่เพิ่งพิมพ์เลขในช่องข้าง ๆ จะเกิด blur → บันทึก+ส่ง ก่อนหนึ่งที
  // แล้วคลิกค่อยมาถึง = ลูกค้าได้ข้อความเดียวกันสองครั้ง และกิน push โควต้าฟรีสองใบ
  const lastNoticeRef = useRef<Record<string, number>>({});
  // เคลมปลาตาย — บิลที่กำลังบันทึก พร้อมค่าที่กรอก
  const [claimOrder, setClaimOrder] = useState<SavedOrder | null>(null);
  // กรอกทีละสายพันธุ์ไม่ได้ บิลหนึ่งตายได้หลายพันธุ์ — เก็บเป็น map ชื่อพันธุ์ → ที่กรอกไว้
  const [claimRows, setClaimRows] = useState<Record<string, { qty: string; refund: string }>>({});
  // เคลมของแต่ละบิล ไว้ติดป้ายบนการ์ด
  const [orderClaims, setOrderClaims] = useState<Record<string, { dead: number; refund: number }>>({});
  const [claimNote, setClaimNote] = useState('');
  const [savingClaim, setSavingClaim] = useState(false);
  const [claimsVersion, setClaimsVersion] = useState(0);
  const [claimTotals, setClaimTotals] = useState({ dead: 0, refund: 0 });
  // ช่วงเวลาที่กดใช้แล้วจริง ๆ ไม่ใช่ค่าที่กำลังพิมพ์อยู่ในช่องวันที่
  // แยกไว้เพราะ setReportPeriod ยังไม่มีผลทันทีตอนกดปุ่ม อ่าน state ตอนนั้นจะได้ค่าเก่า
  const [appliedRange, setAppliedRange] = useState<[string?, string?]>([]);
  const [deleting, setDeleting] = useState(false);

  // Edit state
  const [editingOrder, setEditingOrder] = useState<SavedOrder | null>(null);
  // แก้ที่อยู่ตรงการ์ดเลย ไม่ต้องเปิดหน้าต่างแก้ออเดอร์ทั้งใบ
  // ลูกค้าบางคนไม่ยอมกรอกเองสักที ร้านต้องพิมพ์ให้ ซึ่งเป็นงานที่เกิดบ่อยพอ
  // จะให้ไปเปิดหน้าต่างที่มีทั้งรายการปลาและราคาเพื่อพิมพ์ที่อยู่ช่องเดียวมันเกินจำเป็น
  const [addressDraftFor, setAddressDraftFor] = useState<string | null>(null);
  const [addressDraft, setAddressDraft] = useState('');
  const [savingAddress, setSavingAddress] = useState(false);
  const [isEditingOrder, setIsEditingOrder] = useState(false);
  const [editCopySuccess, setEditCopySuccess] = useState(false);
  const [editItems, setEditItems] = useState<OrderItem[]>([]);
  // ฟอร์มแก้ไขแบบ controlled — เลิกอ่านค่าด้วย getElementById ที่เปราะและพลาดง่าย
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editAddress, setEditAddress] = useState('');
  const [editNote, setEditNote] = useState('');
  const [editActualShipping, setEditActualShipping] = useState('');
  const [editDiscount, setEditDiscount] = useState('');

  // Load data
  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    setLoading(true);
    try {
      const { data: breedsData } = await supabase.from('breeds').select('*').order('name');
      setBreeds(breedsData || []);

      // โหลดข้อมูลบัญชี/ค่าส่ง สำหรับใส่ในข้อความ Copy
      const { data: accountData } = await supabase
        .from('payment_accounts')
        .select('id, bank_name, account_number, account_name, is_active, archived');
      setPayAccounts(accountData || []);
      setActiveAccountId(
        (accountData || []).find((a: any) => a.is_active && !a.archived)?.id ?? null
      );

      const { data: settingsData } = await supabase.from('settings').select('*').limit(1);
      if (settingsData && settingsData.length > 0) {
        setBankInfo(settingsData[0]);
      }

      await loadAllOrders(reportPeriod);
      setAppliedRange(rangeFor(reportPeriod, startDate, endDate));
    } catch (err) {
      console.error('Fetch error:', err);
      toast.error('โหลดข้อมูลไม่สำเร็จ — ข้อมูลที่เห็นอาจไม่ครบ ลองรีเฟรชอีกครั้ง');
    } finally {
      setLoading(false);
    }
  };

  const loadAllOrders = async (
    period: 'today' | 'week' | 'month' | 'year' | 'custom' = 'today',
    customStart?: string,
    customEnd?: string
  ) => {
    try {
      let query = supabase.from('orders').select('*').order('created_at', { ascending: false });

      const now = new Date();
      if (period === 'today') {
        // ห้ามใช้ toISOString().split('T')[0] — มันให้ "วันที่ตาม UTC"
        // ไทยเร็วกว่า UTC 7 ชม. ตอนตี 2 ของวันที่ 2 มันจะได้วันที่ 1 กลับมา
        // ทำให้ยอด "วันนี้" ลากยอดเมื่อวานตั้งแต่ 7 โมงเช้ามารวมด้วย
        // และช่วงเที่ยงวันถึงเที่ยงคืน ยอดที่ขายหลังเที่ยงคืนก็จะหายไปจากรายงาน
        const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        query = query.gte('created_at', todayStart.toISOString());
      } else if (period === 'week') {
        const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
        query = query.gte('created_at', weekAgo);
      } else if (period === 'month') {
        const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
        query = query.gte('created_at', monthStart);
      } else if (period === 'year') {
        const yearStart = new Date(now.getFullYear(), 0, 1).toISOString();
        query = query.gte('created_at', yearStart);
      } else if (period === 'custom' && customStart && customEnd) {
        // ค่าจาก <input type="date"> เป็นวันที่เปล่า ๆ ถ้าส่งดิบ ๆ ฐานข้อมูลจะอ่านเป็น UTC
        // แปลงเป็นเที่ยงคืน–เที่ยงคืนตามเวลาเครื่องก่อน ช่วงที่ได้จะตรงกับวันจริงของร้าน
        query = query
          .gte('created_at', new Date(`${customStart}T00:00:00`).toISOString())
          .lte('created_at', new Date(`${customEnd}T23:59:59.999`).toISOString());
      }

      // บิลที่ยังไม่ถึงมือของทุกวัน ยิงไปพร้อมรายการหลัก
      //
      // แถบ "ลูกค้าคนนี้มีอีก N บิล" เดิมเทียบแค่บิลในช่วงที่เลือก และหน้านี้เปิดมาที่ "วันนี้"
      // ทุกครั้ง ลูกค้าสั่งเมื่อวานใบหนึ่ง วันนี้อีกใบ แถบก็ไม่ขึ้น — ทั้งที่บิลค้างจากวันก่อน ๆ
      // คือตัวที่ต้องรู้ตอนแพ็คที่สุด
      //
      // เอาเฉพาะคอลัมน์ที่ใช้จับคู่ ไม่ลาก items ของบิลเก่ามาทั้งก้อน
      const openQuery = supabase
        .from('orders')
        .select('id, created_at, order_number, status, tracking_number, customer_id, customer_phone, line_user_id')
        .in('status', ['pending', 'shipped'])
        .order('created_at', { ascending: false });

      const [{ data, error }, open] = await Promise.all([query, openQuery]);

      if (error) throw error;

      const transformedData = (data || []).map((order: any) => ({
        id: order.id,
        created_at: order.created_at,
        items: order.items,
        totalAmount: order.total_amount || 0,
        totalFish: order.total_fish || 0,
        shippingFee: order.shipping_fee ?? 60,
        actualShippingFee: order.actual_shipping_fee,
        totalCost: order.total_cost || 0,
        discount: order.discount || 0,
        orderNumber: order.order_number,
        publicToken: order.public_token,
        lineUserId: order.line_user_id,
        status: order.status,
        paymentStatus: order.payment_status,
        paidAmount: order.paid_amount || 0,
        paidAt: order.paid_at ?? null,
        shippedAt: order.shipped_at ?? null,
        deliveredAt: order.delivered_at ?? null,
        paymentAccountId: order.payment_account_id ?? null,
        trackingNumber: order.tracking_number,
        trackingNumbers: order.tracking_numbers || [],
        customerId: order.customer_id,
        customerName: order.customer_name,
        customerPhone: order.customer_phone,
        customerAddress: order.customer_address,
        lineDisplayName: order.line_display_name,
        note: order.note,
      }));

      setAllOrders(transformedData);

      // เก็บเฉพาะใบที่ไม่อยู่ในช่วง — ใบในช่วงถูกกดถึงแล้ว/ยกเลิก/ลบผ่าน allOrders
      // ถ้าเก็บซ้ำไว้สองที่ ใบที่เพิ่งลบหรือกดถึงแล้วจะยังค้างอยู่ในแถบบิลค้าง
      //
      // โหลดส่วนนี้ไม่ขึ้นก็แค่กลับไปเทียบเฉพาะในช่วงเหมือนเดิม ไม่ลากรายการหลักพังไปด้วย
      if (open.error) console.error('Load open bills error:', open.error);
      const loadedIds = new Set(transformedData.map((o) => o.id));
      setOpenBillsElsewhere(
        (open.data || [])
          .filter((r: any) => !loadedIds.has(r.id))
          .map((r: any) => ({
            id: r.id,
            created_at: r.created_at,
            orderNumber: r.order_number,
            status: r.status,
            trackingNumber: r.tracking_number,
            customerId: r.customer_id,
            customerPhone: r.customer_phone,
            lineUserId: r.line_user_id,
          }))
      );

      // แมปสลิปที่ยืนยันแล้วเข้ากับบิล ไว้โชว์ปุ่ม "ดูสลิป"
      const orderIds = transformedData.map((o: any) => o.id);
      if (orderIds.length > 0) {
        const { data: slipRows } = await supabase
          .from('payment_slips')
          .select('order_id, image_path, reviewed_by, reviewed_at')
          .eq('status', 'confirmed')
          .in('order_id', orderIds);
        const map: Record<string, any> = {};
        (slipRows || []).forEach((r: any) => {
          if (r.order_id) map[r.order_id] = r;
        });
        setOrderSlips(map);
      } else {
        // ช่วงนี้ไม่มีบิล — ล้างสลิปของช่วงก่อนทิ้ง ไม่งั้นแมปเก่าค้างอยู่
        setOrderSlips({});
      }

      await loadPendingSlipCount();
    } catch (err) {
      console.error('Load all orders error:', err);
      // เดิมเงียบสนิท หน้าจะโชว์ "ไม่มีบิล" เหมือนช่วงนั้นขายไม่ได้เลย
      // ทั้งที่จริงคือโหลดไม่ผ่าน — ต่างกันคนละเรื่องสำหรับคนที่กำลังดูยอด
      toast.error('โหลดรายการบิลไม่สำเร็จ', {
        description: 'ตัวเลขที่เห็นอาจไม่ครบ กดปุ่มรีเฟรชอีกครั้งครับ',
      });
    }
  };

  // ปลดบัญชี LINE ออกจากบิล
  //
  // บิลผูกกับบัญชีแรกที่เปิดลิงก์ ซึ่งไม่ใช่ลูกค้าเสมอไป — ร้านเปิดเองเพื่อเช็ค
  // หรือลูกค้าส่งต่อให้คนอื่นกดก่อน ปลดแล้วคนถัดไปที่เปิดจะผูกใหม่ได้
  const unlinkLine = async () => {
    const order = orderToUnlink;
    if (!order) return;

    const { data, error } = await supabase.rpc('unlink_order_line_user', { p_order_id: order.id });
    if (error || !data?.ok) {
      toast.error('ปลดการผูกไม่สำเร็จ');
      return;
    }

    setAllOrders((prev) =>
      prev.map((o) => (o.id === order.id ? { ...o, lineUserId: null, lineDisplayName: null } : o))
    );
    setOrderToUnlink(null);
    toast.success('ปลดการผูกแล้ว', { description: 'คนถัดไปที่เปิดลิงก์จะผูกกับบิลนี้แทน' });
  };

  // ── ผูกบัญชี LINE ให้บิลเอง ──────────────────────────────────────
  //
  // บิลผูกบัญชีตอนลูกค้าเปิดลิงก์ใบสรุปในแอป LINE ซึ่งผูกผิดบัญชีได้ง่าย
  // ลูกค้าที่มีไลน์สองบัญชี เปิดลิงก์ด้วยอันหนึ่ง ทักแชทด้วยอีกอัน บิลก็ผูกกับอันที่ไม่ได้แอด OA
  // แจ้งเตือนทุกอย่างหายเงียบ เพราะ LINE ตอบว่าสำเร็จให้ push ที่ส่งหาคนที่ไม่ได้เป็นเพื่อน
  //
  // ของเดิมแก้ได้ทางเดียวคือปลดการผูกแล้วให้ลูกค้าเปิดลิงก์ใหม่ = ต้องไปรบกวนลูกค้า
  // ทั้งที่ร้านเปิดแชทคนนั้นค้างอยู่แล้ว บอทจึงเก็บ id ของทุกคนที่ทักมาไว้ให้เลือกตรงนี้
  const openBindDialog = async (order: SavedOrder) => {
    setOrderToBind(order);
    setContactSearch('');
    setLoadingContacts(true);

    const { data, error } = await supabase
      .from('line_contacts')
      .select('line_user_id, display_name, picture_url, last_message_at')
      .order('last_message_at', { ascending: false })
      .limit(100);

    setLoadingContacts(false);
    if (error) {
      toast.error('โหลดรายชื่อไม่สำเร็จ');
      return;
    }
    setContacts(
      (data ?? []).map((c) => ({
        lineUserId: c.line_user_id,
        displayName: c.display_name,
        pictureUrl: c.picture_url,
        lastMessageAt: c.last_message_at,
      }))
    );
  };

  const bindLine = async (contact: LineContact) => {
    const order = orderToBind;
    if (!order) return;

    setBindingId(contact.lineUserId);
    const { data, error } = await supabase.rpc('bind_order_line_user', {
      p_order_id: order.id,
      p_line_user_id: contact.lineUserId,
    });
    setBindingId(null);

    if (error || !data?.ok) {
      toast.error('ผูกไม่สำเร็จ', {
        description: data?.reason === 'already_linked' ? 'บิลนี้ผูกกับบัญชีนี้อยู่แล้ว' : undefined,
      });
      return;
    }

    setAllOrders((prev) =>
      prev.map((o) =>
        o.id === order.id
          ? { ...o, lineUserId: contact.lineUserId, lineDisplayName: contact.displayName }
          : o
      )
    );
    setOrderToBind(null);

    // ผูกสำเร็จแล้วจริง แต่แถวติดตามพัสดุอาจย้ายตามไม่ได้ถ้าเลขถูกบิลอื่นถือไว้
    // บอกไปตรง ๆ ดีกว่าให้ร้านคิดว่าจบแล้ว แล้วมารู้ตอนลูกค้าไม่ได้ข่าวอีกรอบ
    toast.success(`ผูกกับ ${contact.displayName || 'บัญชี LINE'} แล้ว`, {
      description: data.tracking_stuck
        ? 'แต่เลขพัสดุยังถูกบิลอื่นถือไว้ — แจ้งเตือนพัสดุจะยังไม่ไปหาบัญชีนี้'
        : 'กด "แจ้งลูกค้า" ได้เลย',
    });
  };

  // ช่วงเวลาเดียวกับที่ loadAllOrders ใช้ เพื่อให้ยอดเคลมกับยอดขายพูดถึงช่วงเดียวกัน
  // (เหตุผลเรื่อง timezone อยู่ในคอมเมนต์ของ loadAllOrders — อย่าใช้ toISOString().split)
  const rangeFor = (
    period: 'today' | 'week' | 'month' | 'year' | 'custom',
    from?: string,
    to?: string
  ): [string?, string?] => {
    const now = new Date();
    if (period === 'today')
      return [new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()];
    if (period === 'week') return [new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString()];
    if (period === 'month') return [new Date(now.getFullYear(), now.getMonth(), 1).toISOString()];
    if (period === 'year') return [new Date(now.getFullYear(), 0, 1).toISOString()];
    if (period === 'custom' && from && to)
      return [
        new Date(`${from}T00:00:00`).toISOString(),
        new Date(`${to}T23:59:59.999`).toISOString(),
      ];
    return [];
  };

  // เปิดกล่องเคลม — ตั้งค่าเริ่มต้นจากบิล
  const openClaim = (order: SavedOrder) => {
    setClaimOrder(order);
    setClaimRows({});
    setClaimNote('');
  };

  /** สายพันธุ์ปลาในบิล ไม่ซ้ำ — อาหารไม่นับ */
  const breedsOf = (order: SavedOrder | null) =>
    Array.from(
      new Set(
        (order?.items || [])
          .filter((i: OrderItem) => i.kind !== 'food')
          .map((i: OrderItem) => i.breedName)
      )
    );

  const setClaimRow = (breed: string, field: 'qty' | 'refund', value: string) =>
    setClaimRows((prev) => {
      const row = prev[breed] ?? { qty: '', refund: '' };
      return { ...prev, [breed]: { ...row, [field]: value } };
    });

  const claimDraftTotals = () => {
    let dead = 0;
    let refund = 0;
    for (const r of Object.values(claimRows)) {
      const q = Number(r.qty) || 0;
      if (q > 0) {
        dead += q;
        refund += Number(r.refund) || 0;
      }
    }
    return { dead, refund };
  };

  const saveClaim = async () => {
    if (!claimOrder) return;
    // แถวไหนกรอกจำนวนไว้ก็เป็นเคลมหนึ่งแถว — ตายหลายพันธุ์ก็บันทึกทีเดียวจบ
    const rows = Object.entries(claimRows)
      .map(([breed, r]) => ({ breed, qty: Number(r.qty) || 0, refund: Number(r.refund) || 0 }))
      .filter((r) => r.qty > 0);

    if (rows.length === 0) {
      toast.error('ใส่จำนวนปลาที่ตายอย่างน้อยหนึ่งสายพันธุ์ครับ');
      return;
    }

    setSavingClaim(true);
    const { error } = await supabase.from('claims').insert(
      rows.map((r) => ({
        order_id: claimOrder.id,
        breed_name: r.breed,
        dead_qty: r.qty,
        refund_amount: r.refund,
        note: claimNote.trim() || null,
        created_by: user?.username || null,
      }))
    );
    setSavingClaim(false);

    if (error) {
      toast.error('บันทึกเคลมไม่สำเร็จ');
      return;
    }

    setClaimOrder(null);
    setClaimsVersion((v) => v + 1);
    loadClaimTotals();
    loadOrderClaims();
    const t = rows.reduce((a, r) => ({ dead: a.dead + r.qty, refund: a.refund + r.refund }), { dead: 0, refund: 0 });
    toast.success(`บันทึกเคลมแล้ว — ตาย ${t.dead} ตัว`, {
      description: t.refund > 0 ? `คืน ฿${t.refund.toLocaleString()} · หักออกจากกำไรให้แล้ว` : undefined,
    });
  };

  // ช่วงเปลี่ยนเมื่อไหร่ก็ดึงเคลมใหม่ ทั้งยอดรวมและป้ายบนการ์ด
  // เดิมโหลดแค่ตอนเปิดหน้า พอสลับช่วงแล้วตัวเลขค้างของเดิมไว้
  useEffect(() => {
    // ตอนเพิ่งเปิดหน้ายังไม่ได้ตั้งช่วง ยิงตอนนี้จะได้เคลมทั้งหมดตั้งแต่เปิดร้าน
    // มาแวบหนึ่งก่อนค่าจริงจะมาทับ
    if (appliedRange.length === 0) return;
    loadClaimTotals();
    loadOrderClaims();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appliedRange]);

  // เคลมของแต่ละบิลที่แสดงอยู่ ไว้ติดป้ายบนการ์ด
  // ดึงทีเดียวทั้งช่วง ไม่ยิงทีละบิล
  const loadOrderClaims = async () => {
    try {
      const rows = await fetchClaims(...appliedRange);
      const map: Record<string, { dead: number; refund: number }> = {};
      for (const c of rows) {
        const cur = map[c.order_id] || { dead: 0, refund: 0 };
        map[c.order_id] = { dead: cur.dead + c.dead_qty, refund: cur.refund + c.refund_amount };
      }
      setOrderClaims(map);
    } catch {
      setOrderClaims({});
    }
  };

  // ยอดเคลมรวมของช่วงที่เลือก — เอาไปหักกำไรในหน้าสรุป
  const loadClaimTotals = async () => {
    try {
      const rows = await fetchClaims(...appliedRange);
      setClaimTotals({
        dead: rows.reduce((sum, c) => sum + c.dead_qty, 0),
        refund: rows.reduce((sum, c) => sum + c.refund_amount, 0),
      });
    } catch {
      // โหลดยอดเคลมพลาดไม่ควรทำให้หน้าสรุปพัง แค่ถือว่ายังไม่มี
      setClaimTotals({ dead: 0, refund: 0 });
    }
  };

  // นับสลิปที่รอตรวจ — head:true คือขอแค่จำนวน ไม่ดึงแถวจริงมาให้เปลืองเน็ต
  const loadPendingSlipCount = async () => {
    const { count, error } = await supabase
      .from('payment_slips')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'pending');

    if (!error) setPendingSlipCount(count || 0);
  };

  // ดึงบิลใหม่ตามช่วงเวลาที่เลือกอยู่ — เดิมต้องรีโหลดทั้งหน้าถึงจะเห็นบิลที่เพิ่งออก
  const refresh = async () => {
    setRefreshing(true);
    await loadAllOrders(reportPeriod, startDate, endDate);
    setRefreshing(false);
    toast.success('อัปเดตข้อมูลแล้ว');
  };

  // คัดลอกที่อยู่จัดส่ง เรียง เบอร์ / ชื่อ / ที่อยู่ ไว้แปะฟอร์มส่งพัสดุได้เลย
  //
  // ชื่อวางรูปแบบเดียวกับที่แสดงในการ์ด: ชื่อจริง (ชื่อ LINE)
  // ร้านจะได้เห็นว่าบิลนี้คุยกับใครตอนไล่พิมพ์ใบแปะกล่อง ไม่ต้องเปิดสลับหน้าจอ
  // ถ้าไม่มีชื่อจริง ชื่อ LINE ยืนเดี่ยวแทน
  const nameLine = (order: SavedOrder) => {
    const name = order.customerName?.trim();
    const line = order.lineDisplayName?.trim();
    if (name && line) return `${name} (${line})`;
    return name || line || '';
  };

  const formatAddress = (order: SavedOrder) =>
    [order.customerPhone, nameLine(order), order.customerAddress]
      .map((v) => (v || '').trim())
      .filter(Boolean)
      .join('\n');

  const copyAddress = async (order: SavedOrder) => {
    const text = formatAddress(order);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAddressId(order.id);
      setTimeout(() => setCopiedAddressId(null), 2000);
    } catch {
      toast.error('คัดลอกไม่สำเร็จ');
    }
  };

  // คัดลอกที่อยู่ทุกบิลที่แสดงอยู่ (ตามช่วงเวลา/ฟิลเตอร์ที่เลือก) ทีเดียว
  // แต่ละบิลคั่นด้วยเลขบิล + เส้นแบ่ง ไว้ไล่พิมพ์ที่อยู่ส่งพัสดุเป็นชุด
  const copyAllAddresses = async (orders: SavedOrder[]) => {
    const blocks = orders
      .filter((o) => o.customerAddress?.trim() || o.customerPhone?.trim())
      .map((o) => formatAddress(o));
    if (blocks.length === 0) {
      toast.error('ไม่มีบิลที่มีที่อยู่ให้คัดลอก');
      return;
    }
    try {
      await navigator.clipboard.writeText(blocks.join('\n──────────\n'));
      toast.success(`คัดลอกที่อยู่ ${blocks.length} บิลแล้ว`);
    } catch {
      toast.error('คัดลอกไม่สำเร็จ');
    }
  };

  // เปิดรูปสลิปเป็น modal ในหน้าเดียว ไม่เด้งแท็บใหม่
  // บัคเก็ต private ต้องขอ signed URL ตอนกด
  const viewSlip = async (orderId: string) => {
    const slip = orderSlips[orderId];
    if (!slip) return;
    setSlipModalUrl('loading');
    const { data, error } = await supabase.storage.from('slips').createSignedUrl(slip.image_path, 300);
    if (error || !data?.signedUrl) {
      setSlipModalUrl(null);
      toast.error('เปิดสลิปไม่สำเร็จ');
      return;
    }
    setSlipModalUrl(data.signedUrl);
  };

  // Function สำหรับดึงค่าต้นทุนจาก breed โดยตรง (ไม่ดึงจาก item.cost)
  const getItemCost = (breedId: string, type: string): number => {
    if (!breedId) return 0;
    const breed = breeds.find((b: Breed) => b.id === breedId);
    if (!breed) return 0;
    return type === 'piece'
      ? breed.premium_cost_piece || 0
      : type === 'pair'
        ? breed.premium_cost_pair || 0
        : breed.premium_cost_set || 0;
  };

  // ต้นทุนต่อหน่วย: ปลาดึงจาก breed, อาหารใช้ต้นทุนที่บันทึกไว้ในรายการ (ไม่มี breed)
  const resolveItemCost = (item: OrderItem): number =>
    item.kind === 'food' ? item.cost || 0 : item.breedId ? getItemCost(item.breedId, item.type) : 0;

  // อัปเดตสถานะแบบ optimistic แล้ว rollback ถ้าเซิร์ฟเวอร์ปฏิเสธ
  const setOrderStatus = async (order: SavedOrder, status: OrderStatus) => {
    const previous = allOrders;
    setAllOrders((orders) => orders.map((o) => (o.id === order.id ? { ...o, status } : o)));

    const { error } = await supabase.from('orders').update({ status }).eq('id', order.id);
    if (error) {
      setAllOrders(previous);
      toast.error('อัปเดตสถานะไม่สำเร็จ');
    }
  };

  const setPaymentStatus = async (order: SavedOrder, paymentStatus: PaymentStatus) => {
    // จ่ายครบ = ยอดที่จ่ายเท่ายอดบิล, ยังไม่จ่าย = 0, มัดจำปล่อยให้กรอกเอง
    const paidAmount =
      paymentStatus === 'paid'
        ? order.totalAmount || 0
        : paymentStatus === 'unpaid'
          ? 0
          : order.paidAmount || 0;

    // วันที่เงินเข้า — ใช้ทำงบตามเงินเข้าจริงในหน้าบัญชี
    // ถ้าบิลนี้เคยมีวันที่แล้วต้องคงไว้ ไม่งั้นกดสลับ จ่ายแล้ว↔มัดจำ ทีเดียว
    // วันรับเงินจะเลื่อนมาเป็นวันนี้ แล้วงบเดือนเก่าเปลี่ยนย้อนหลังโดยไม่มีใครตั้งใจ
    const paidAt =
      paymentStatus === 'unpaid' ? null : (order.paidAt ?? new Date().toISOString());

    // บิลที่ยังไม่จ่ายโชว์บัญชีที่ใช้รับเงินอยู่ตอนนี้ พอกดว่าได้รับเงินก็ตราอันนั้นลงไป
    // ยอดแยกรายบัญชีในหน้าบัญชีจะได้ตรงกับบัญชีที่ลูกค้าเห็นตอนโอนจริง
    const stampAccount =
      paymentStatus !== 'unpaid' && order.paymentStatus === 'unpaid' && activeAccountId
        ? { payment_account_id: activeAccountId }
        : {};

    const previous = allOrders;
    setAllOrders((orders) =>
      orders.map((o) => (o.id === order.id ? { ...o, paymentStatus, paidAmount, paidAt } : o))
    );

    const { error } = await supabase
      .from('orders')
      .update({
        payment_status: paymentStatus,
        paid_amount: paidAmount,
        paid_at: paidAt,
        ...stampAccount,
      })
      .eq('id', order.id);

    if (error) {
      setAllOrders(previous);
      toast.error('อัปเดตการชำระเงินไม่สำเร็จ');
    }
  };

  // เลขพัสดุนี้ถูกบิลอื่นถือครองอยู่ไหม — คืนบิลที่ถือถ้าชน
  //
  // เกณฑ์เดียวกับฝั่ง DB (sync_parcel_subscription): ลูกค้าคนเดียวกันส่งรวมกล่องได้
  // แถวกำพร้าเพราะบิลเดิมถูกลบก็ย้ายมาได้ ห้ามเฉพาะการแย่งจากบิลอื่นที่ยังอยู่
  //
  // อ่านรายการติดตามไม่ขึ้นก็ถือว่าไม่ผ่าน — fail closed
  // เดาว่า "คงไม่ชนหรอก" แล้วเขียนไปเลย คือท่าที่ทำให้เรื่องนี้เกิดตั้งแต่แรก
  const findTrackingConflict = async (order: SavedOrder, tracking: string) => {
    const { data: row, error } = await supabase
      .from('parcel_subscriptions')
      .select('order_id, line_user_id')
      .eq('tracking_number', tracking)
      .maybeSingle();

    if (error) return { unreadable: true, orderNumber: null };
    if (!row?.order_id) return null;
    if (row.order_id === order.id) return null;
    if (row.line_user_id === order.lineUserId) return null;

    const { data: holder } = await supabase
      .from('orders')
      .select('order_number')
      .eq('id', row.order_id)
      .maybeSingle();

    return { unreadable: false, orderNumber: (holder?.order_number as string | undefined) ?? null };
  };

  /**
   * แพ็ครวมกล่อง — ยัดเลขพัสดุของบิลนี้ให้บิลอื่นของลูกค้าคนเดียวกัน
   *
   * ฐานข้อมูลรองรับอยู่แล้ว: sync_parcel_subscription เจอเลขซ้ำที่เป็นบัญชี LINE
   * เดียวกันจะคืน 'shared' ไม่ใช่ error แล้วปล่อยให้บิลแรกถือการติดตามไว้คนเดียว
   * ลูกค้าจึงได้แจ้งเตือนครั้งเดียวต่อกล่อง ไม่ใช่ครั้งละบิล
   *
   * ไม่ส่งข้อความหาลูกค้าจากตรงนี้ — บิลที่ถือเลขส่งไปแล้วตอนคีย์เลข
   * ยิงซ้ำอีกใบก็ได้ข้อความซ้ำเรื่องกล่องเดียวกัน
   */
  const mergeIntoOneBox = async (order: SavedOrder, mates: OpenBill[]) => {
    const tracking = order.trackingNumber?.trim().toUpperCase();
    if (!tracking || mergingId) return;

    setMergingId(order.id);
    const ids = mates.map((m) => m.id);
    const { error } = await supabase
      .from('orders')
      .update({ tracking_number: tracking, status: 'shipped' })
      .in('id', ids);
    setMergingId(null);

    if (error) {
      toast.error('รวมกล่องไม่สำเร็จ');
      return;
    }

    setAllOrders((prev) =>
      prev.map((o) =>
        ids.includes(o.id)
          ? {
              ...o,
              trackingNumber: tracking,
              status: 'shipped' as OrderStatus,
              shippedAt: o.shippedAt ?? order.shippedAt ?? new Date().toISOString(),
            }
          : o
      )
    );

    // ใบที่อยู่นอกช่วงวันที่ก็ต้องเห็นว่ารวมแล้ว ไม่งั้นการ์ดจะชวนให้กดรวมกล่องซ้ำอีกรอบ
    setOpenBillsElsewhere((prev) =>
      prev.map((o) =>
        ids.includes(o.id) ? { ...o, trackingNumber: tracking, status: 'shipped' as OrderStatus } : o
      )
    );

    // ผูกการติดตามให้บิลที่เพิ่งรวมเข้ามาด้วย เผื่อบิลเดิมไม่มีบัญชี LINE
    // แต่ใบใหม่มี — จะได้ไม่มีกล่องไหนหลุดจากการติดตาม
    for (const id of ids) {
      await supabase.rpc('sync_parcel_subscription', { p_order_id: id });
    }

    toast.success(`รวมกล่องแล้ว ${mates.length + 1} บิล`, {
      description: `ทุกใบใช้เลข ${tracking} — ลูกค้าได้แจ้งเตือนครั้งเดียว`,
    });
  };

  /**
   * รวมบิล — ย้ายรายการ ยอดที่จ่ายแล้ว และสลิปของบิลอื่นเข้ามาในบิลนี้ แล้วยกเลิกบิลเหล่านั้น
   *
   * เปิดกล่องยืนยันพร้อมถามฐานข้อมูลก่อนว่าจะได้ตัวเลขเท่าไหร่ (p_apply = false)
   * ร้านเห็นยอดใหม่ ค่าส่ง และยอดค้าง/จ่ายเกิน ก่อนกด เพราะรวมแล้วย้อนกลับไม่ได้
   */
  const openMergeBills = async (order: SavedOrder, mates: OpenBill[]) => {
    setMergeBills({ order, mates, preview: null, error: null });

    const { data, error } = await supabase.rpc('merge_orders', {
      p_target: order.id,
      p_sources: mates.map((m) => m.id),
      p_apply: false,
    });
    const result = data as MergeResult | null;

    // ปิดกล่องไปแล้ว หรือเปิดของบิลอื่นแทนระหว่างรอ — ทิ้งผลนี้
    setMergeBills((prev) =>
      !prev || prev.order.id !== order.id
        ? prev
        : error || !result?.ok
          ? { ...prev, error: mergeErrorText(error, result) }
          : { ...prev, preview: result }
    );
  };

  const confirmMergeBills = async () => {
    if (!mergeBills?.preview || mergingBills) return;
    const { order, mates } = mergeBills;

    setMergingBills(true);
    const { data, error } = await supabase.rpc('merge_orders', {
      p_target: order.id,
      p_sources: mates.map((m) => m.id),
      p_apply: true,
    });
    setMergingBills(false);

    const result = data as MergeResult | null;
    if (error || !result?.ok) {
      // ระหว่างเปิดกล่องค้างไว้ อาจมีสลิปเข้ามาหรือบิลถูกแก้ — บอกเหตุผลล่าสุดในกล่องเลย
      setMergeBills({ ...mergeBills, preview: null, error: mergeErrorText(error, result) });
      return;
    }

    setMergeBills(null);
    await loadAllOrders(reportPeriod, startDate, endDate);

    const overpaid = result.overpaid ?? 0;
    toast.success(`รวมเป็นบิล ${result.order_number} แล้ว`, {
      description:
        overpaid > 0
          ? `ลูกค้าจ่ายเกินมา ฿${overpaid.toLocaleString()} — คืนเงินหรือหักรอบหน้า`
          : `ยอดใหม่ ฿${(result.total_amount ?? 0).toLocaleString()} — ส่งลิงก์ใบสรุปของบิลนี้ให้ลูกค้าได้เลย`,
      duration: overpaid > 0 ? 12000 : 6000,
    });
  };

  // ปุ่ม "ส่งซ้ำ" ส่งการ์ดสถานะพัสดุใบเดียว ไม่ใช่ข้อความจัดส่งทั้งชุดอีกรอบ
  //
  // ข้อความจัดส่งมีคำทักทาย เลขบิล คำอธิบายการแจ้งเตือน และคำชวนรีวิวของร้าน
  // พ่วงมาด้วย เหมาะกับตอนส่งครั้งแรก แต่ปุ่มนี้ใช้ตอนกู้เคสที่การติดตามหลุด
  // สิ่งที่อยากบอกคือ "ของอยู่ตรงนี้แล้ว" ไม่ใช่ทักทายใหม่ทั้งชุด
  //
  // หน้าแอดมินสร้างการ์ดเองไม่ได้ (ต้องดึงสถานะสดจากไปรษณีย์ก่อน)
  // จึงหยอดเลขพัสดุลงคิว แล้วให้บอทไปประกอบการ์ดตอนส่ง — ได้ของสดเสมอ
  //
  // message ที่ใส่ไปเป็นตัวสำรอง บอทใช้เมื่อไปรษณีย์ล่มหรือเลขยังไม่เข้าระบบ
  const queueParcelCard = async (order: SavedOrder, tracking: string) => {
    try {
      const { error } = await supabase.from('line_notifications').insert({
        line_user_id: order.lineUserId,
        order_id: order.id,
        tracking_number: tracking,
        message: `📦 พัสดุ ${tracking}\nบิล ${order.orderNumber}`,
      });

      if (error) throw error;
      lastNoticeRef.current[order.id] = Date.now();
      return true;
    } catch (err) {
      console.error('[PARCEL CARD]', err);
      return false;
    }
  };

  // ข้อความ "จัดส่งแล้ว" ลงคิว LINE พร้อมข้อความ/รูปที่ร้านตั้งไว้ในหน้าตั้งค่า
  //
  // ล้มเหลวตรงนี้ไม่ควรทำให้การบันทึกเลขพัสดุพัง — เลขบันทึกไปแล้วและติดตามได้แล้ว
  const queueShippingNotice = async (order: SavedOrder, tracking: string, subscribed: boolean) => {
    try {
      const { data: cfg } = await supabase
        .from('settings')
        .select('shipping_message, shipping_images')
        .limit(1)
        .maybeSingle();

      const { error } = await supabase.from('line_notifications').insert({
        line_user_id: order.lineUserId,
        order_id: order.id,
        // ไม่สัญญาว่าจะแจ้งอัตโนมัติ ถ้าสมัครติดตามไม่ผ่าน
        // ประกอบใน utils เพราะกล่องแจ้งเตือนที่ส่งไม่สำเร็จต้องอ่านข้อความนี้กลับไปประกอบใหม่
        message: buildShippingNotice({
          orderNumber: order.orderNumber ?? '',
          tracking,
          promiseAlerts: subscribed,
          extra: cfg?.shipping_message,
        }),
        images: cfg?.shipping_images || [],
      });

      if (error) throw error;
      lastNoticeRef.current[order.id] = Date.now();
      return true;
    } catch (err) {
      console.error('[SHIPPING NOTICE]', err);
      return false;
    }
  };

  // กรอกเลขพัสดุ → บันทึกลงออเดอร์ แล้วสมัครติดตามให้บอท LINE ในคราวเดียว
  // บอท poll ตาราง parcel_subscriptions อยู่แล้ว จึงไม่ต้องมี API คั่นกลาง
  const saveTrackingNumber = async (order: SavedOrder, raw: string) => {
    const tracking = raw.trim().toUpperCase();
    if (!tracking) return;

    if (!/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(tracking)) {
      toast.error('รูปแบบเลขพัสดุไม่ถูกต้อง', { description: 'ต้องเป็นแบบ EX123456789TH' });
      return;
    }

    // เช็คก่อนเขียนอะไรทั้งสิ้น
    //
    // เขียนไปก่อนแล้วค่อยตีกลับตอนสมัครติดตามยังไม่พอ — เลขของลูกค้าคนอื่นจะค้างอยู่บน
    // ใบสรุปของบิลนี้ ซึ่งลูกค้าเปิดดูเองได้ตลอด และสถานะบิลก็เด้งเป็น "ส่งแล้ว" ทั้งที่ยังไม่ได้ส่ง
    // ความผิดพลาดถึงลูกค้าอยู่ดี แม้จะไม่ได้ push อะไรออกไป
    const conflict = await findTrackingConflict(order, tracking);
    if (conflict?.unreadable) {
      toast.error('เช็คเลขพัสดุไม่ได้ — ยังไม่ได้บันทึกอะไร', {
        description: 'อ่านรายการติดตามไม่ขึ้น ลองกดบันทึกใหม่อีกทีครับ',
        duration: 8000,
      });
      return;
    }
    if (conflict) {
      toast.error('เลขพัสดุนี้อยู่ในบิลอื่นแล้ว — ยังไม่ได้บันทึกอะไร', {
        description:
          `${conflict.orderNumber ? `บิล ${conflict.orderNumber}` : 'อีกบิลหนึ่ง'} ถืออยู่ — ` +
          'ถ้าตั้งใจย้ายมาบิลนี้ ให้กดปลดการผูกที่บิลนั้นก่อน',
        duration: 12000,
      });
      return;
    }

    // เขียนที่ tracking_numbers เท่านั้น — tracking_number เป็นเงาที่ trigger ซิงก์ให้
    // กรอกช่องกล่องแรกคือแก้กล่องแรก กล่องที่เหลือต้องอยู่ครบ
    const nextBoxes = [tracking, ...(order.trackingNumbers || []).slice(1)];

    const { error } = await supabase
      .from('orders')
      // shipped_at เฉพาะครั้งแรก — แก้เลขที่กรอกผิดไม่ใช่การส่งใหม่
      // ถ้าเขียนทับ จำนวนวันขนส่งจะรีเซ็ตทุกครั้งที่แก้เลข
      .update({
        tracking_numbers: nextBoxes,
        status: 'shipped',
        ...(order.shippedAt ? {} : { shipped_at: new Date().toISOString() }),
      })
      .eq('id', order.id);

    if (error) {
      toast.error('บันทึกเลขพัสดุไม่สำเร็จ');
      return;
    }

    setAllOrders((orders) =>
      orders.map((o) =>
        o.id === order.id
          ? {
              ...o,
              trackingNumber: tracking,
              trackingNumbers: nextBoxes,
              status: 'shipped' as OrderStatus,
              shippedAt: o.shippedAt ?? new Date().toISOString(),
            }
          : o
      )
    );

    if (!order.lineUserId) {
      toast.warning('บันทึกเลขพัสดุแล้ว แต่ยังแจ้งเตือนอัตโนมัติไม่ได้', {
        description: 'ลูกค้ายังไม่เคยเปิดใบสรุปในแอป LINE — พอเปิดเมื่อไหร่ ระบบสมัครติดตามให้เอง',
        duration: 6000,
      });
      return;
    }

    // ฝั่ง DB เป็นคนตัดสินว่าสมัครติดตามได้ไหม และมี trigger คอยเรียกซ้ำให้เอง
    // ตอนลูกค้าเปิดใบสรุปผูกบัญชีทีหลัง — ที่นี่เรียกตรงเพื่อเอาเหตุผลมาบอกร้านทันที
    const { data: sub, error: subError } = await supabase.rpc('sync_parcel_subscription', {
      p_order_id: order.id,
    });

    const subscribed = !subError && sub?.ok === true;

    // ด่านสอง เผื่อการเช็คก่อนหน้าอ่านไม่ขึ้น หรือมีคนกรอกเลขเดียวกันคาบเกี่ยวกัน
    // ห้ามส่งอะไรถึงลูกค้าตรงนี้เด็ดขาด — ข้อความ LINE ถอนคืนไม่ได้
    // และเลขที่จะส่งไปเป็นของอีกบิลหนึ่ง ให้ร้านไปแก้ให้จบก่อนแล้วค่อยกดปุ่ม "ส่งซ้ำ"
    if (sub?.reason === 'taken_by_other_order') {
      toast.error('เลขพัสดุนี้อยู่ในบิลอื่น — ยังไม่ได้แจ้งลูกค้า', {
        description: `บิล ${sub.order_number ?? '—'} ถืออยู่ — ปลดการผูกที่บิลนั้นก่อน แล้วกดปุ่ม "ส่งซ้ำ" ที่บิลนี้`,
        duration: 12000,
      });
      return;
    }

    if (!subscribed) {
      // เลขไม่ได้ชนกับใคร แค่สมัครติดตามไม่ผ่าน — ข้อความยังถูกต้อง ส่งได้ตามปกติ
      // (ข้างล่างจะตัดบรรทัดสัญญาว่าจะแจ้งอัตโนมัติออกให้เอง)
      toast.error('บันทึกเลขพัสดุแล้ว แต่สมัครติดตามไม่สำเร็จ', {
        description: subError?.message ?? sub?.reason ?? 'ไม่ทราบสาเหตุ',
        duration: 8000,
      });
    }

    // แจ้งลูกค้าทันทีว่าส่งของแล้ว
    //
    // บอทที่ poll สถานะพัสดุจะเงียบจนกว่าไปรษณีย์จะสแกนครั้งแรก ซึ่งกินเวลาเป็นชั่วโมง
    // ลูกค้าที่เพิ่งคุยกับร้านอยู่ควรได้รู้ตั้งแต่ตอนนี้ว่าของออกไปแล้ว
    //
    // ครั้งแรกส่งข้อความเต็ม (ทักทาย เลขบิล คำชวนรีวิว) — เป็นการบอกว่าของออกแล้ว
    // แต่ถ้าช่องนี้เคยมีเลขอยู่ก่อน แปลว่ากำลัง "แก้เลขที่กรอกผิด" ไม่ใช่แจ้งส่งใหม่
    // ส่งข้อความเต็มซ้ำจะได้คำทักทายกับลิงก์รีวิวซ้ำอีกก้อนในแชทเดิม
    // ทั้งที่สิ่งเดียวที่เปลี่ยนคือเลขพัสดุ — ส่งการ์ดสถานะใบเดียวพอ
    const isCorrection = !!order.trackingNumber?.trim();

    if (isCorrection) {
      await queueParcelCard(order, tracking);
    } else {
      await queueShippingNotice(order, tracking, subscribed);
    }

    if (subscribed) {
      toast.success(
        isCorrection
          ? 'แก้เลขพัสดุแล้ว — ส่งการ์ดสถานะใบใหม่ให้ลูกค้า'
          : 'บันทึกแล้ว — แจ้งลูกค้าและติดตามสถานะให้อัตโนมัติ'
      );
    }
  };

  // เพิ่มกล่องที่สองขึ้นไปให้บิลเดิม
  //
  // บิลเดียวแต่ปลาเยอะจนต้องแยกกล่อง เดิมไม่มีที่เก็บเลขที่สอง ร้านต้องแตกบิล
  // ซึ่งพังทั้งยอดรวม สลิปที่จ่ายมาแล้ว และการเคลมปลาตายของบิลนั้น
  const addTrackingBox = async (order: SavedOrder, raw: string) => {
    const tracking = raw.trim().toUpperCase();
    if (!tracking) return;

    if (!/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(tracking)) {
      toast.error('รูปแบบเลขพัสดุไม่ถูกต้อง', { description: 'ต้องเป็นแบบ EX123456789TH' });
      return;
    }

    const boxes = order.trackingNumbers?.length
      ? order.trackingNumbers
      : [order.trackingNumber, ''].filter(Boolean) as string[];

    if (boxes.includes(tracking)) {
      toast.error('เลขนี้อยู่ในบิลนี้แล้ว');
      return;
    }

    // ด่านเดียวกับกล่องแรก — เลขของลูกค้าคนอื่นห้ามหลุดมาอยู่บนใบสรุปของบิลนี้
    const conflict = await findTrackingConflict(order, tracking);
    if (conflict?.unreadable) {
      toast.error('เช็คเลขพัสดุไม่ได้ — ยังไม่ได้บันทึกอะไร', { duration: 8000 });
      return;
    }
    if (conflict) {
      toast.error('เลขพัสดุนี้อยู่ในบิลอื่นแล้ว — ยังไม่ได้บันทึกอะไร', {
        description: `${conflict.orderNumber ? `บิล ${conflict.orderNumber}` : 'อีกบิลหนึ่ง'} ถืออยู่`,
        duration: 12000,
      });
      return;
    }

    const nextBoxes = [...boxes, tracking];
    const { error } = await supabase
      .from('orders')
      .update({ tracking_numbers: nextBoxes })
      .eq('id', order.id);

    if (error) {
      toast.error('เพิ่มกล่องไม่สำเร็จ');
      return;
    }

    setAllOrders((orders) =>
      orders.map((o) => (o.id === order.id ? { ...o, trackingNumbers: nextBoxes } : o))
    );
    setAddingBoxFor(null);

    if (!order.lineUserId) {
      toast.success(`เพิ่มกล่องที่ ${nextBoxes.length} แล้ว`, {
        description: 'ลูกค้ายังไม่เคยเปิดใบสรุปในแอป LINE จึงยังแจ้งอัตโนมัติไม่ได้',
      });
      return;
    }

    const { data: sub } = await supabase.rpc('sync_parcel_subscription', { p_order_id: order.id });
    if (sub?.reason === 'taken_by_other_order') {
      toast.error('เลขพัสดุนี้อยู่ในบิลอื่น — ยังไม่ได้แจ้งลูกค้า', {
        description: `บิล ${sub.order_number ?? '—'} ถืออยู่`,
        duration: 12000,
      });
      return;
    }

    // การ์ดใบเดียวของกล่องใหม่ — ไม่ส่งข้อความจัดส่งเต็มซ้ำ ลูกค้าได้ไปแล้วตอนกล่องแรก
    await queueParcelCard(order, tracking);
    toast.success(`เพิ่มกล่องที่ ${nextBoxes.length} แล้ว — แจ้งลูกค้าและติดตามให้อัตโนมัติ`);
  };

  const removeTrackingBox = async (order: SavedOrder, tracking: string) => {
    const nextBoxes = (order.trackingNumbers || []).filter((t) => t !== tracking);

    const { error } = await supabase
      .from('orders')
      .update({ tracking_numbers: nextBoxes })
      .eq('id', order.id);

    if (error) {
      toast.error('เอากล่องออกไม่สำเร็จ');
      return;
    }

    setAllOrders((orders) =>
      orders.map((o) =>
        o.id === order.id
          ? { ...o, trackingNumbers: nextBoxes, trackingNumber: nextBoxes[0] }
          : o
      )
    );

    // ตัวซิงก์เป็นคนเก็บแถวติดตามของกล่องที่ถูกเอาออก (ยกให้บิลที่รวมกล่อง หรือลบทิ้ง)
    await supabase.rpc('sync_parcel_subscription', { p_order_id: order.id });
    toast.success('เอากล่องออกแล้ว');
  };

  // ส่งเลขพัสดุให้ลูกค้าใน LINE อีกรอบ
  //
  // ใช้ตอนกู้เคสที่การติดตามหลุดไปเงียบ ๆ — ลูกค้าเพิ่งมาผูกบัญชี LINE ทีหลัง
  // หรือเลขเคยถูกบิลอื่นยึดไป (บิลทดสอบที่กรอกเลขเดียวกัน)
  //
  // ซิงก์การติดตามก่อนส่งเสมอ ไม่งั้นข้อความไปถึงแต่บอทยังไม่ตามให้ = สัญญาลอย ๆ
  const resendTracking = async (order: SavedOrder, mode: 'card' | 'full' = 'card') => {
    const tracking = order.trackingNumber?.trim().toUpperCase();
    if (!tracking || resendingId) return;

    const since = Date.now() - (lastNoticeRef.current[order.id] || 0);
    if (since < 5000) {
      toast.info('เพิ่งส่งไปเมื่อสักครู่', { description: 'ลูกค้าได้เลขพัสดุนี้ไปแล้ว' });
      return;
    }

    if (!order.lineUserId) {
      toast.warning('ยังส่งให้ไม่ได้', {
        description: 'บิลนี้ยังไม่ผูกบัญชี LINE — ให้ลูกค้าเปิดใบสรุปในแอป LINE ก่อน',
        duration: 6000,
      });
      return;
    }

    setResendingId(order.id);
    try {
      const { data: sub, error: subError } = await supabase.rpc('sync_parcel_subscription', {
        p_order_id: order.id,
      });
      const subscribed = !subError && sub?.ok === true;

      // ยังชนกับบิลอื่นอยู่ = ยังไม่ได้แก้ ไม่ส่งอะไรออกไปทั้งนั้น
      if (sub?.reason === 'taken_by_other_order') {
        toast.error('ยังส่งให้ไม่ได้ — เลขนี้อยู่ในบิลอื่น', {
          description: `บิล ${sub.order_number ?? '—'} ถืออยู่ — ปลดการผูกที่บิลนั้นก่อน แล้วค่อยกดส่งซ้ำ`,
          duration: 12000,
        });
        return;
      }

      const sent =
        mode === 'full'
          ? await queueShippingNotice(order, tracking, subscribed)
          : await queueParcelCard(order, tracking);

      if (!sent) {
        toast.error('ส่งเลขพัสดุไม่สำเร็จ');
        return;
      }

      // ส่งไปแล้วก็จริง แต่ถ้าติดตามไม่ผ่านต้องบอกร้าน ไม่งั้นเข้าใจว่าจบแล้ว
      //
      // ยกเว้นบิลที่ปิดไปแล้ว (reason 'closed') ของถึงมือลูกค้าไปแล้ว ไม่มีอะไรให้ตามต่อ
      // เป็นผลปกติ ไม่ใช่ความผิดพลาดที่ร้านต้องไปตามแก้
      const closed = sub?.reason === 'closed';

      if (!subscribed && !closed) {
        toast.warning('ส่งเลขให้ลูกค้าแล้ว แต่ยังติดตามอัตโนมัติไม่ได้', {
          description: subError?.message ?? sub?.reason ?? 'ไม่ทราบสาเหตุ',
          duration: 10000,
        });
        return;
      }

      toast.success(
        mode === 'full' ? 'ส่งข้อความแจ้งจัดส่งให้ลูกค้าแล้ว' : 'ส่งการ์ดสถานะพัสดุให้ลูกค้าแล้ว',
        {
        description: closed
          ? 'บิลนี้ปิดไปแล้ว ส่งให้ดูอย่างเดียว ไม่ได้ติดตามต่อ'
          : 'ติดตามสถานะให้อัตโนมัติเรียบร้อย',
        }
      );
    } finally {
      setResendingId(null);
    }
  };


  // Dashboard stats
  const dashboardStats = useMemo(() => {
    const totalSales = allOrders.reduce((sum, order) => sum + (order.totalAmount || 0), 0);
    let totalFish = 0;
    let totalFreeQty = 0; // จำนวนตัวที่แถมฟรี (แปลงคู่/ชุดเป็นตัวแล้ว)
    let totalFreeValue = 0; // มูลค่าของแถมฟรีรวม
    // ส่วนลดอยู่สองที่ — ท้ายบิล (order.discount) กับรายตัว (item.discount)
    // ท้ายบิลอย่างเดียวไม่ครบ และยอดขายก็หักไปแล้วทั้งคู่ จึงไม่มีที่ไหนบอกว่าลดไปเท่าไหร่
    let totalDiscount = 0;
    let discountedOrders = 0;
    allOrders.forEach((order) => {
      const billDiscount = order.discount || 0;
      const itemDiscount = (order.items ?? []).reduce(
        (sum: number, item: OrderItem) => sum + (item.discount || 0),
        0
      );
      totalDiscount += billDiscount + itemDiscount;
      if (billDiscount + itemDiscount > 0) discountedOrders += 1;

      order.items?.forEach((item: OrderItem) => {
        if (item.kind === 'food') return; // อาหารไม่นับเป็นจำนวนปลา/ของแถม
        const mult = item.type === 'piece' ? 1 : item.type === 'pair' ? 2 : 3;
        totalFish += item.quantity * mult;
        const free = item.freeQty || 0;
        if (free > 0) {
          totalFreeQty += free * mult;
          totalFreeValue += free * item.price;
        }
      });
    });

    let totalFishCost = 0;
    let totalFoodCost = 0; // แยกต้นทุนอาหารออก เพราะจ่ายคนละเจ้ากับปลา
    let totalFoodSales = 0;
    let totalProfit = 0;
    // ?? ไม่ใช่ || — บิลที่ร้านยกค่าส่งให้เป็น 0 ไม่ใช่ "ไม่ได้ตั้งค่า"
    // ใช้ || จะนับค่าส่งฟรีเป็น 60 ทุกใบ รายได้ค่าส่งกับกำไรในรายงานจะเพี้ยน
    const totalShippingIncome = allOrders.reduce((sum, order) => sum + (order.shippingFee ?? 60), 0);
    const totalShippingCost = allOrders.reduce(
      (sum, order) =>
        sum +
        (order.actualShippingFee !== undefined && order.actualShippingFee !== null
          ? order.actualShippingFee
          : order.shippingFee ?? 60),
      0
    );

    allOrders.forEach((order) => {
      let orderFishCost = 0;
      let orderFoodCost = 0;
      order.items?.forEach((item: OrderItem) => {
        const c = resolveItemCost(item) * item.quantity;
        if (item.kind === 'food') {
          orderFoodCost += c;
          totalFoodSales += calculateItemTotal(item);
        } else {
          orderFishCost += c;
        }
      });

      totalFishCost += orderFishCost;
      totalFoodCost += orderFoodCost;

      const revenue = order.totalAmount || 0;
      const shipping =
        order.actualShippingFee !== undefined && order.actualShippingFee !== null
          ? order.actualShippingFee
          : order.shippingFee ?? 60;
      totalProfit += revenue - orderFishCost - orderFoodCost - shipping;
    });

    const avgOrderValue = allOrders.length > 0 ? totalSales / allOrders.length : 0;

    // Breed stats
    const breedStats: { [key: string]: { name: string; qty: number; sales: number; cost: number } } = {};
    allOrders.forEach((order) => {
      order.items.forEach((item: OrderItem) => {
        // อาหารไม่ใช่สายพันธุ์ปลา ไม่ควรไปแย่งอันดับใน "สายพันธุ์ขายดี"
        // (มียอดขาย/ต้นทุนอาหารแยกเป็นช่องของตัวเองอยู่แล้ว)
        if (item.kind === 'food') return;
        const statKey = item.breedId;

        if (!breedStats[statKey]) {
          breedStats[statKey] = { name: item.breedName, qty: 0, sales: 0, cost: 0 };
        }
        const paidQty = item.quantity - (item.freeQty || 0);
        const itemCost = resolveItemCost(item);
        breedStats[statKey].qty += item.quantity;
        breedStats[statKey].sales += item.price * paidQty - (item.discount || 0);
        breedStats[statKey].cost += itemCost * item.quantity;
      });
    });

    const topBreeds = Object.values(breedStats)
      .sort((a, b) => b.sales - a.sales)
      .slice(0, 10);

    // Customer stats
    const customerStats: {
      [key: string]: { name: string; orders: number; totalSpent: number; totalFish: number };
    } = {};
    allOrders.forEach((order) => {
      const customerName = order.customerName || 'ไม่ระบุชื่อ';
      if (!customerStats[customerName]) {
        customerStats[customerName] = { name: customerName, orders: 0, totalSpent: 0, totalFish: 0 };
      }
      customerStats[customerName].orders += 1;
      customerStats[customerName].totalSpent += order.totalAmount || 0;
      customerStats[customerName].totalFish += fishCountOf(order.items);
    });

    const topCustomers = Object.values(customerStats)
      .sort((a, b) => b.totalSpent - a.totalSpent)
      .slice(0, 10);

    return {
      totalOrders: allOrders.length,
      totalSales,
      totalFishCost,
      totalShippingIncome,
      totalShippingCost,
      totalFish,
      totalFreeQty,
      totalFreeValue,
      totalDiscount,
      discountedOrders,
      totalFoodCost,
      totalFoodSales,
      // หักเงินที่คืนลูกค้าตอนปลาตายออกจากกำไร
      // ไม่หักแล้วตัวเลขจะสูงเกินจริงทุกเดือน
      totalProfit: totalProfit - claimTotals.refund,
      totalRefund: claimTotals.refund,
      totalDeadFish: claimTotals.dead,
      avgOrderValue,
      topBreeds,
      topCustomers,
    };
  }, [allOrders, claimTotals]);

  // Order actions
  const updateOrder = async () => {
    if (!editingOrder) return;
    const orderId = editingOrder.id;
    try {
      const updatedItems = editItems;
      const updatedDiscount = Number(editDiscount) || 0;
      // ?? ไม่ใช่ || — บิลที่ค่าส่งเป็น 0 (ส่งฟรี) ต้องคงเป็น 0 ไม่ใช่เด้งเป็น 60
      const shippingFee = editingOrder.shippingFee ?? 60;

      // ใช้ calculateItemTotal ตัวเดียวกับตอนออกบิล ไม่งั้นรายการที่ส่วนลดเกินราคา
      // จะกลายเป็นยอดติดลบตอนแก้ไข ทั้งที่ตอนสร้างบิลถูกปัดเป็น 0
      //
      // Math.max(0) ครอบทั้งก้อนด้วย ให้ตรงกับตอนออกบิลที่หน้าขาย (grandTotal)
      // ส่วนลดท้ายบิลที่พิมพ์เกินยอด (1000 ในบิล 900) เคยบันทึกยอดติดลบลงฐานข้อมูลได้
      // แล้วหน้าลูกค้าจะโชว์ -฿100 พร้อม QR ที่สร้างไม่ได้
      const newTotalAmount = Math.max(
        0,
        updatedItems.reduce((sum, item) => sum + calculateItemTotal(item), 0) -
          updatedDiscount +
          shippingFee
      );

      const newTotalFish = fishCountOf(updatedItems);
      const newTotalCost = updatedItems.reduce((sum, item) => {
        const itemCost = resolveItemCost(item);
        return sum + itemCost * item.quantity;
      }, 0);
      const newActualShippingFee =
        editActualShipping.trim() !== '' ? Number(editActualShipping) : editingOrder.actualShippingFee;

      const { error } = await supabase
        .from('orders')
        .update({
          items: updatedItems,
          total_amount: newTotalAmount,
          total_fish: newTotalFish,
          total_cost: newTotalCost,
          actual_shipping_fee: newActualShippingFee,
          discount: updatedDiscount,
          customer_name: editName.trim() || null,
          customer_phone: editPhone.trim() || null,
          customer_address: editAddress.trim() || null,
          note: editNote.trim() || null,
        })
        .eq('id', orderId);

      if (error) throw error;

      setAllOrders((prev) =>
        prev.map((order) =>
          order.id === orderId
            ? {
                ...order,
                items: updatedItems,
                totalAmount: newTotalAmount,
                totalFish: newTotalFish,
                totalCost: newTotalCost,
                actualShippingFee: newActualShippingFee,
                discount: updatedDiscount,
                customerName: editName.trim(),
                customerPhone: editPhone.trim(),
                customerAddress: editAddress.trim(),
                note: editNote.trim(),
              }
            : order
        )
      );

      toast.success('แก้ไขออเดอร์เรียบร้อย!');
      setIsEditingOrder(false);
      setEditingOrder(null);
    } catch (err) {
      console.error('Update order error:', err);
      toast.error('แก้ไขไม่สำเร็จ');
    }
  };

  // ลบบิลคือลบจริงจากฐานข้อมูล กู้คืนไม่ได้
  // confirm() ของเบราว์เซอร์ไม่บอกว่ากำลังลบใบไหน — บนมือถือกดพลาดแล้วจบเลย
  // จึงถามด้วยกล่องที่โชว์เลขบิล ชื่อลูกค้า และยอด ให้ตรวจก่อน
  const deleteOrder = async () => {
    const order = orderToDelete;
    if (!order) return;

    setDeleting(true);
    const { error } = await supabase.from('orders').delete().eq('id', order.id);
    setDeleting(false);

    if (error) {
      console.error('Delete order error:', error);
      toast.error('ลบไม่สำเร็จ');
      return;
    }

    setAllOrders((prev) => prev.filter((o) => o.id !== order.id));
    setOrderToDelete(null);
    toast.success(`ลบบิล ${order.orderNumber || ''} แล้ว`);
  };

  const saveOrderAddress = async (order: SavedOrder) => {
    const address = addressDraft.trim();
    if (!address) return;

    setSavingAddress(true);
    const { error } = await supabase
      .from('orders')
      .update({ customer_address: address })
      .eq('id', order.id);

    if (error) {
      setSavingAddress(false);
      toast.error('บันทึกที่อยู่ไม่สำเร็จ');
      return;
    }

    // ลูกค้าที่ไม่เคยกรอกเองก็จะไม่มีที่อยู่ในประวัติ บิลหน้าต้องพิมพ์ใหม่ทุกครั้ง
    // เติมให้ครั้งแรกครั้งเดียว ไม่ทับของเดิม — ที่อยู่ที่ลูกค้ากรอกเองต้องชนะเสมอ
    if (order.customerId) {
      const { data: c } = await supabase
        .from('customers')
        .select('address')
        .eq('id', order.customerId)
        .maybeSingle();

      if (c && !c.address?.trim()) {
        await supabase.from('customers').update({ address }).eq('id', order.customerId);
      }
    }

    setAllOrders((prev) =>
      prev.map((o) => (o.id === order.id ? { ...o, customerAddress: address } : o))
    );
    setSavingAddress(false);
    setAddressDraftFor(null);
    toast.success('บันทึกที่อยู่แล้ว');
  };

  // Edit items helpers
  const openEditModal = (order: SavedOrder) => {
    setEditingOrder(order);
    setEditName(order.customerName || '');
    setEditPhone(order.customerPhone || '');
    setEditAddress(order.customerAddress || '');
    setEditNote(order.note || '');
    setEditActualShipping(order.actualShippingFee != null ? String(order.actualShippingFee) : '');
    setEditDiscount(order.discount ? String(order.discount) : '');
    // Recalculate prices from breed settings
    const itemsWithUpdatedPrices = (order.items || []).map((item: OrderItem) => {
      const breed = breeds.find((b: Breed) => b.id === item.breedId);
      if (breed) {
        const newPrice =
          item.type === 'piece'
            ? breed.premium_price_piece || 0
            : item.type === 'pair'
              ? breed.premium_price_pair || 0
              : breed.premium_price_set || 0;
        return { ...item, price: newPrice };
      }
      return item;
    });
    setEditItems(itemsWithUpdatedPrices);
    setIsEditingOrder(true);
  };

  const getItemPrice = (breedId: string, type: string) => {
    if (!breedId) return 0;
    const breed = breeds.find((b: Breed) => b.id === breedId);
    if (!breed) return 0;
    return type === 'piece'
      ? breed.premium_price_piece || 0
      : type === 'pair'
        ? breed.premium_price_pair || 0
        : breed.premium_price_set || 0;
  };

  const addEditItem = (breedId: string) => {
    const breed = breeds.find((b: Breed) => b.id === breedId);
    if (!breed) return;
    const newItem: OrderItem = {
      id: '',
      breedId,
      breedName: breed.name,
      price: getItemPrice(breed.id, 'piece'),
      quantity: 1,
      type: 'piece',
      gender: 'male',
      freeQty: 0,
      discount: 0,
    };
    setEditItems([...editItems, newItem]);
  };

  const removeEditItem = (index: number) => {
    setEditItems(editItems.filter((_, i) => i !== index));
  };

  const updateEditItem = (index: number, field: keyof OrderItem, value: any) => {
    const updated = [...editItems];
    updated[index] = { ...updated[index], [field]: value };

    // Auto-update price when breed/type changes
    if (field === 'breedId' || field === 'type') {
      const item = updated[index];
      if (item.breedId) {
        updated[index].price = getItemPrice(item.breedId, item.type);

        if (field === 'breedId') {
          const breed = breeds.find((b: Breed) => b.id === item.breedId);
          if (breed) updated[index].breedName = breed.name;
        }
      }
    }

    setEditItems(updated);
  };

  if (loading) {
    return (
      <Layout>
        <PageLoader />
      </Layout>
    );
  }

  const byPayment =
    paymentFilter === 'all'
      ? allOrders
      : // บิลที่ยกเลิกไม่ค้างเงินใคร ไม่ควรโผล่ตอนกรองหา "ยังไม่จ่าย"
        // ใบที่ถูกรวมถูกตั้งเป็น unpaid หลังย้ายเงินออกไปแล้ว ปล่อยไว้จะกลายเป็นรายการให้ไล่เก็บ
        // (ยอดค้างชำระด้านบนกรองออกอยู่แล้ว ตัวกรองนี้ตกหล่นไปตัวเดียว)
        allOrders.filter(
          (o) => o.status !== 'cancelled' && (o.paymentStatus || 'unpaid') === paymentFilter
        );

  const byShipping =
    shipFilter === 'all' ? byPayment : byPayment.filter((o) => o.status === shipFilter);

  const searched = searchTerm.trim()
    ? byShipping.filter((order) => {
        const term = searchTerm.toLowerCase();
        // เบอร์โทรเทียบเฉพาะตัวเลข จะได้ค้น "081-234" กับ "081234" เจอเหมือนกัน
        // แต่เทียบต่อเมื่อคำค้นไม่มีตัวอักษรปนเลย ไม่งั้นค้น "EX9876" จะไปโดนเบอร์
        // ที่บังเอิญมีเลขเรียงกันแบบนั้นอยู่ข้างใน
        const digits = term.replace(/\D/g, '');
        const phoneLike = digits.length >= 3 && !/[a-z\u0E00-\u0E7F]/i.test(term);

        return (
          order.orderNumber?.toLowerCase().includes(term) ||
          order.customerName?.toLowerCase().includes(term) ||
          (phoneLike && !!order.customerPhone?.replace(/\D/g, '').includes(digits)) ||
          (order.trackingNumbers || [order.trackingNumber]).some((t) =>
            t?.toLowerCase().includes(term)
          ) ||
          order.items?.some((item: OrderItem) => item.breedName?.toLowerCase().includes(term)) ||
          order.note?.toLowerCase().includes(term) ||
          order.customerAddress?.toLowerCase().includes(term) ||
          order.id?.toLowerCase().includes(term)
        );
      })
    : byShipping;

  // ── ภาพรวมการจัดส่ง ──
  //
  // ตอบสามคำถามที่ร้านถามทุกวันโดยไม่ต้องเลื่อนดูทีละใบ:
  // เหลือกี่กล่องต้องแพ็ค · อะไรกำลังวิ่งอยู่ · อะไรค้างนานผิดปกติ
  //
  // ข้อสุดท้ายสำคัญสุดกับปลาเป็น — ยิ่งค้างนานยิ่งเสี่ยงตายกลางทาง
  // และเป็นข้อเดียวที่ต้องลงมือทำอะไรต่อ ไม่ใช่แค่รู้ไว้
  const STUCK_DAYS = 3;
  const now = Date.now();
  const daysSince = (iso?: string | null) =>
    iso ? Math.floor((now - new Date(iso).getTime()) / 86_400_000) : null;

  const shipOverview = {
    pending: allOrders.filter((o) => o.status === 'pending').length,
    shipped: allOrders.filter((o) => o.status === 'shipped').length,
    delivered: allOrders.filter((o) => o.status === 'delivered').length,
    cancelled: allOrders.filter((o) => o.status === 'cancelled').length,
  };

  // ส่งไปแล้วแต่ยังไม่ถึง และผ่านมานานเกินปกติ
  // ใบที่ยังไม่มี shipped_at (บิลก่อนเพิ่มคอลัมน์) ไม่นับ — เดาเวลาไม่ได้
  const stuckOrders = allOrders
    .filter((o) => o.status === 'shipped' && (daysSince(o.shippedAt) ?? 0) >= STUCK_DAYS)
    .map((o) => ({ ...o, days: daysSince(o.shippedAt) ?? 0 }))
    .sort((a, b) => b.days - a.days);

  // บิลที่ค้าง "รอส่ง" นานเกินกว่าจะเป็นของที่ต้องแพ็คจริง
  //
  // ช่อง "รอส่ง" ถูกอ่านว่า "วันนี้ต้องแพ็คกี่กล่อง" แต่มันนับบิลเก่าที่ไม่เคยถูกปิดด้วย
  // ของจริงมี 141 ใบที่ยังเป็นรอส่ง และ 131 ใบในนั้นเก่ากว่า 30 วันโดยไม่มีเลขพัสดุเลย
  // — เป็นบิลยุคก่อนที่ร้านจะใช้ปุ่มสถานะ ไม่ใช่ของที่ยังไม่ได้ส่ง
  //
  // ไม่ไปแก้ข้อมูลให้เอง เพราะต้องให้ร้านตัดสินใจว่าบิลพวกนั้นได้เงินแล้วจริงไหม
  // แต่ตัวเลขบนการ์ดต้องไม่โกหกว่ามีของรอแพ็คร้อยกว่ากล่องในระหว่างนี้
  const STALE_PENDING_DAYS = 14;
  const stalePending = allOrders
    .filter(
      (o) =>
        o.status === 'pending' &&
        !o.trackingNumber &&
        (daysSince(o.created_at) ?? 0) >= STALE_PENDING_DAYS
    )
    .map((o) => ({ ...o, days: daysSince(o.created_at) ?? 0 }))
    .sort((a, b) => b.days - a.days);

  // ใช้เวลาส่งเฉลี่ย — นับเฉพาะใบที่มีทั้งสองเวลาจริง
  const transitDays = allOrders
    .filter((o) => o.shippedAt && o.deliveredAt)
    .map((o) => (new Date(o.deliveredAt!).getTime() - new Date(o.shippedAt!).getTime()) / 86_400_000);
  const avgTransit =
    transitDays.length > 0 ? transitDays.reduce((a, b) => a + b, 0) / transitDays.length : null;

  // บิลของลูกค้าคนเดียวกันที่ยังไม่ได้ส่ง
  //
  // ตัวนับกล่องข้างล่างดูจากเลขพัสดุ ซึ่งรู้ได้ก็ต่อเมื่อใส่เลขไปแล้ว
  // แต่จังหวะที่ต้องรู้จริง ๆ คือตอนกำลังแพ็ค — ยังไม่มีเลขสักใบ
  // ตรงนั้นแหละที่ต้องบอกว่า "คนนี้มีอีกใบ อย่าแพ็คแยก"
  //
  // เทียบกับบิลค้างนอกช่วงวันที่ด้วย และนับเป็นคนเดียวกันเมื่อ customer_id / เบอร์ / LINE
  // ตรงกันดอกไหนก็ได้ (เหตุผลอยู่ใน utils/person.ts) — ไม่ใช้ชื่อ เพราะคนละคนใช้ชื่อซ้ำกันได้
  const knownBills: OpenBill[] = [...allOrders, ...openBillsElsewhere];
  const personOf = groupByPerson(knownBills);

  const openBillsByPerson = new Map<string, OpenBill[]>();
  for (const o of knownBills) {
    if (o.status === 'delivered' || o.status === 'cancelled') continue;
    const p = personOf.get(o.id)!;
    openBillsByPerson.set(p, [...(openBillsByPerson.get(p) ?? []), o]);
  }

  // กล่องเดียวกันข้ามช่วงวันที่ — ไว้บอกบนการ์ดว่าใบนี้รวมกล่องไปกับใบไหนแล้ว
  // แยกจาก boxes ข้างล่างซึ่งนับกล่องเฉพาะในช่วงที่เลือก
  const billsByTracking = new Map<string, OpenBill[]>();
  for (const o of knownBills) {
    const t = o.trackingNumber?.trim().toUpperCase();
    if (!t) continue;
    billsByTracking.set(t, [...(billsByTracking.get(t) ?? []), o]);
  }

  // ใบที่เก่ากว่านี้ยังขึ้นในแถบให้รู้ว่ามี แต่ไม่มีปุ่มรวมบิล — เกณฑ์เดียวกับ merge_orders
  const inMergeWindow = (o: OpenBill) =>
    now - new Date(o.created_at).getTime() <= MERGE_WINDOW_DAYS * 86_400_000;

  // จำนวนคนที่สั่งจริง — เทียบกับจำนวนบิลได้ทันทีว่าต่างกันกี่ใบ
  // บิลที่ไม่รู้ว่าเป็นใครนับเป็นหนึ่งคน ไม่งั้นจะไปโผล่เป็น "บิลคนซ้ำ" ทั้งที่ไม่มีอะไรบอกว่าซ้ำ
  const peopleCount = new Set(
    allOrders.filter((o) => o.status !== 'cancelled').map((o) => personOf.get(o.id))
  ).size;

  // เลขพัสดุหนึ่งเลข = หนึ่งกล่อง ไม่ว่าจะมีกี่บิลอยู่ในนั้น
  //
  // ร้านนับกล่องตอนแพ็คแล้วมาเทียบกับจำนวนบิล ซึ่งไม่เท่ากันเมื่อลูกค้า
  // สั่งหลายบิลแล้วขอรวมส่งกล่องเดียว — เดิมต้องไล่ดูเองว่าใบไหนซ้ำกับใบไหน
  const boxes = new Map<string, string[]>();
  for (const o of allOrders) {
    const t = o.trackingNumber?.trim().toUpperCase();
    if (!t) continue;
    boxes.set(t, [...(boxes.get(t) ?? []), o.orderNumber ?? '—']);
  }
  const sharedBoxes = new Map([...boxes].filter(([, v]) => v.length > 1));

  // ── 3. บิลที่ลูกค้ายังไม่ส่งที่อยู่มา — ตัวที่ค้างแพ็คของอยู่จริง ๆ
  const filteredOrders = missingAddressOnly
    ? searched.filter((o) => !o.customerAddress?.trim())
    : searched;

  const missingAddressCount = allOrders.filter(
    (o) => !o.customerAddress?.trim() && o.status !== 'cancelled'
  ).length;

  const outstanding = allOrders
    .filter((o) => (o.paymentStatus || 'unpaid') !== 'paid' && o.status !== 'cancelled')
    .reduce((sum, o) => sum + Math.max(0, (o.totalAmount || 0) - (o.paidAmount || 0)), 0);

  return (
    <Layout>
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-4">
        <PageHeader
          title="บิล & ยอดขาย"
          description="จัดการออเดอร์และดูสรุปผลของร้าน"
          action={
            <Button variant="outline" onClick={refresh} disabled={refreshing} className="w-full sm:w-auto">
              <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} />
              รีเฟรช
            </Button>
          }
        />

        {/* ช่วงเวลา — เลื่อนแนวนอนได้บนมือถือ */}
        <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4">
          {PERIODS.map((p) => (
            <button
              key={p.key}
              onClick={() => {
                setReportPeriod(p.key);
                if (p.key !== 'custom') {
                  loadAllOrders(p.key);
                  setAppliedRange(rangeFor(p.key));
                }
              }}
              className={cn(
                'h-9 shrink-0 rounded-full border px-3.5 text-sm font-medium transition-colors',
                reportPeriod === p.key
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-card text-muted-foreground hover:bg-accent'
              )}
            >
              {p.label}
            </button>
          ))}
        </div>

        {reportPeriod === 'custom' && (
          <Card className="gap-0 py-0">
            <CardContent className="grid gap-3 px-4 py-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <div className="space-y-1.5">
                <Label htmlFor="start-date">จากวันที่</Label>
                <Input
                  id="start-date"
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="end-date">ถึงวันที่</Label>
                <Input
                  id="end-date"
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                />
              </div>
              <Button
                onClick={() => {
                  loadAllOrders('custom', startDate, endDate);
                  setAppliedRange(rangeFor('custom', startDate, endDate));
                }}
                disabled={!startDate || !endDate}
              >
                ดูรายงาน
              </Button>
            </CardContent>
          </Card>
        )}

        <FailedNotifications />

        <Tabs value={adminView} onValueChange={(v) => setAdminView(v as typeof adminView)}>
          <TabsList className="grid w-full grid-cols-4 sm:w-auto sm:inline-flex">
            <TabsTrigger value="orders" onClick={() => loadAllOrders(reportPeriod)}>
              <ClipboardList className="size-4" /> รายการบิล
            </TabsTrigger>
            <TabsTrigger value="dashboard" onClick={() => loadAllOrders(reportPeriod)}>
              สรุปยอด
            </TabsTrigger>
            <TabsTrigger value="claims">
              <HeartCrack className="size-4" /> เคลม
            </TabsTrigger>
            <TabsTrigger value="slips">
              <Receipt className="size-4" /> สลิป
              {/* ขึ้นเฉพาะตอนมีของรอจริง ๆ — เลข 0 ค้างอยู่ตลอดจะกลายเป็นสิ่งที่ตาเลิกมอง */}
              {pendingSlipCount > 0 && (
                <span className="bg-destructive text-destructive-foreground ml-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-xs font-semibold tabular-nums">
                  {pendingSlipCount > 99 ? '99+' : pendingSlipCount}
                </span>
              )}
            </TabsTrigger>
          </TabsList>

          {/* ───────── รายการบิล ───────── */}
          <TabsContent value="orders" className="mt-4 space-y-3">
            <SearchInput
              value={searchTerm}
              onChange={setSearchTerm}
              placeholder="ค้นหาเลขบิล / ชื่อ / เบอร์โทร / สายพันธุ์…"
            />

            <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4">
              {PAYMENT_FILTERS.map((f) => (
                <button
                  key={f.key}
                  onClick={() => setPaymentFilter(f.key as 'all' | PaymentStatus)}
                  className={cn(
                    'h-8 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors',
                    paymentFilter === f.key
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-card text-muted-foreground hover:bg-accent'
                  )}
                >
                  {f.label}
                </button>
              ))}

              <span className="bg-border mx-1 w-px shrink-0" aria-hidden />

              <button
                onClick={() => setMissingAddressOnly((v) => !v)}
                className={cn(
                  'flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors',
                  missingAddressOnly
                    ? 'bg-warning/15 text-warning border-warning/40'
                    : 'bg-card text-muted-foreground hover:bg-accent'
                )}
              >
                <MapPinOff className="size-3.5" />
                ยังไม่มีที่อยู่
                {missingAddressCount > 0 && ` (${missingAddressCount})`}
              </button>
            </div>

            {/* สถานะการส่ง — มีตัวเลขกำกับเพราะใช้ตอนนับของก่อนแพ็ค
                "รอส่ง 6" บอกได้เลยว่าเหลือกี่กล่องต้องเตรียม โดยไม่ต้องกดเข้าไปนับ */}
            <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4">
              {SHIP_FILTERS.map((f) => {
                const n =
                  f.key === 'all'
                    ? byPayment.length
                    : byPayment.filter((o) => o.status === f.key).length;
                return (
                  <button
                    key={f.key}
                    onClick={() => setShipFilter(f.key as 'all' | OrderStatus)}
                    className={cn(
                      'h-8 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors',
                      shipFilter === f.key
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-card text-muted-foreground hover:bg-accent',
                      // ไม่มีสักใบก็ยังโชว์ปุ่มไว้ ตำแหน่งปุ่มจะได้ไม่ขยับไปมาระหว่างวัน
                      n === 0 && shipFilter !== f.key && 'opacity-50'
                    )}
                  >
                    {f.label} {n}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground text-sm">
                พบ {filteredOrders.length} รายการ
                {searchTerm && ` (จาก ${allOrders.length})`}
                {boxes.size > 0 && (
                  <>
                    {' · '}
                    <span className={cn(sharedBoxes.size > 0 && 'text-primary font-medium')}>
                      {boxes.size} กล่อง
                    </span>
                    {sharedBoxes.size > 0 && ` (รวมกล่อง ${sharedBoxes.size})`}
                  </>
                )}
              </span>
              <div className="flex items-center gap-2">
                {outstanding > 0 && (
                  <Badge variant="danger">ค้างชำระ ฿{outstanding.toLocaleString()}</Badge>
                )}
                {filteredOrders.some(
                  (o: SavedOrder) => o.customerAddress?.trim() || o.customerPhone?.trim()
                ) && (
                  <Button variant="outline" size="sm" onClick={() => copyAllAddresses(filteredOrders)}>
                    <Copy className="size-3.5" /> คัดลอกที่อยู่ทั้งหมด
                  </Button>
                )}
              </div>
            </div>

            {filteredOrders.length === 0 ? (
              <Card>
                <EmptyState
                  icon={ClipboardList}
                  title="ไม่พบบิลในช่วงเวลานี้"
                  description="ลองเปลี่ยนช่วงเวลาหรือตัวกรองด้านบน"
                />
              </Card>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {filteredOrders.map((order, index) => {
                  // Calculate cost using getItemCost (breed-based)
                  const orderCost =
                    order.items?.reduce((sum: number, item: OrderItem) => {
                      const cost = resolveItemCost(item);
                      return sum + cost * item.quantity;
                    }, 0) || 0;
                  const shippingFee = order.shippingFee ?? 60;
                  const actualShipping =
                    order.actualShippingFee !== undefined && order.actualShippingFee !== null
                      ? order.actualShippingFee
                      : 0;
                  const orderProfit = (order.totalAmount || 0) - orderCost - (actualShipping || 0);
                  const payMeta = PAYMENT_META[(order.paymentStatus || 'unpaid') as PaymentStatus];
                  const statusMeta = STATUS_META[(order.status || 'pending') as OrderStatus];
                  const cancelled = order.status === 'cancelled';

                  return (
                    <Card key={order.id} className="gap-0 py-0">
                      <CardContent className="space-y-3 px-4 py-3.5">
                        {/* หัวบิล */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-primary font-semibold">
                              {order.orderNumber || `#${allOrders.length - index}`}
                            </p>
                            <p className="text-muted-foreground text-xs">
                              {new Date(order.created_at).toLocaleString('th-TH', {
                                dateStyle: 'medium',
                                timeStyle: 'short',
                              })}
                            </p>
                          </div>
                          <p className="shrink-0 text-xl font-semibold tabular-nums">
                            ฿{(order.totalAmount || 0).toLocaleString()}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {/* บิลที่ยกเลิกไม่มีอะไรให้เก็บ ป้าย "ยังไม่จ่าย" บนนั้นอ่านเหมือนลูกค้ายังค้างเงิน
                              เกิดกับบิลที่ถูกรวมทุกใบ เพราะ merge_orders ย้ายเงินไปบิลปลายทางแล้ว
                              ตั้งใบเดิมเป็น unpaid ยอด 0 — ไม่มีใครค้างอะไรทั้งนั้น */}
                          {!cancelled && (
                            <Badge variant={payMeta.variant}>
                              {payMeta.label}
                              {order.paymentStatus === 'deposit' &&
                                (order.paidAmount || 0) > 0 &&
                                ` ฿${(order.paidAmount || 0).toLocaleString()}`}
                            </Badge>
                          )}
                          <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                          {orderSlips[order.id] && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-6 px-2 text-xs"
                              onClick={() => viewSlip(order.id)}
                              title={`อนุมัติโดย ${orderSlips[order.id].reviewed_by || '-'}`}
                            >
                              <Receipt className="size-3" /> ดูสลิป
                            </Button>
                          )}
                        </div>

                        {/* สถานะ — แก้ได้ทันที */}
                        <div className={cn('grid gap-2', cancelled ? 'grid-cols-1' : 'grid-cols-2')}>
                          {/* ยกเลิกแล้วก็ไม่มีสถานะการจ่ายให้ตั้ง — เหลือไว้แต่ช่องสถานะบิล
                              เผื่อร้านอยากย้อนการยกเลิก แล้วช่องนี้ค่อยกลับมาเอง */}
                          {!cancelled && (
                            <Select
                              value={order.paymentStatus || 'unpaid'}
                              onValueChange={(v) => setPaymentStatus(order, v as PaymentStatus)}
                            >
                              <SelectTrigger size="sm" className="w-full">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="unpaid">⏳ ยังไม่จ่าย</SelectItem>
                                <SelectItem value="deposit">💵 มัดจำ</SelectItem>
                                <SelectItem value="paid">💰 จ่ายแล้ว</SelectItem>
                              </SelectContent>
                            </Select>
                          )}
                          <Select
                            value={order.status || 'pending'}
                            onValueChange={(v) => setOrderStatus(order, v as OrderStatus)}
                          >
                            <SelectTrigger size="sm" className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="pending">📦 รอส่ง</SelectItem>
                              <SelectItem value="shipped">🚚 ส่งแล้ว</SelectItem>
                              <SelectItem value="delivered">✅ ถึงแล้ว</SelectItem>
                              <SelectItem value="cancelled">✖ ยกเลิก</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        {/* เลขพัสดุ — กรอกแล้วบอท LINE จะเริ่มติดตามให้ลูกค้าทันที */}
                        <div className="flex items-center gap-2">
                          <Input
                            defaultValue={order.trackingNumber || ''}
                            placeholder="เลขพัสดุ EX123456789TH"
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') e.currentTarget.blur();
                            }}
                            onBlur={(e) => {
                              const v = e.target.value.trim().toUpperCase();
                              if (v && v !== (order.trackingNumber || '')) saveTrackingNumber(order, v);
                            }}
                            className="h-9 flex-1 uppercase"
                          />
          {/* แจ้งสถานะซ้ำ — ลูกค้าหาข้อความเก่าไม่เจอ หรือการติดตามหลุดไปแล้ว
                              ส่งการ์ดสถานะใบเดียว ไม่ใช่ข้อความจัดส่งทั้งชุดอีกรอบ
                              ชื่อปุ่มเดิมคือ "ส่งซ้ำ" ซึ่งอ่านแล้วเหมือนส่งของเดิมซ้ำ
                              พอเปลี่ยนมาส่งการ์ดแล้วชื่อนั้นจะพาให้เข้าใจผิด */}
                          {order.trackingNumber && order.lineUserId && (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-9 shrink-0 px-2.5"
                                  disabled={resendingId === order.id}
                                  title="เลือกว่าจะแจ้งลูกค้าแบบไหน"
                                >
                                  {resendingId === order.id ? (
                                    <Loader2 className="size-3.5 animate-spin" />
                                  ) : (
                                    <Send className="size-3.5" />
                                  )}
                                  แจ้งลูกค้า
                                  <ChevronDown className="size-3.5 opacity-60" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-64">
                                <DropdownMenuItem
                                  className="flex-col items-start gap-0.5"
                                  onClick={() => resendTracking(order, 'card')}
                                >
                                  <span className="font-medium">การ์ดสถานะอย่างเดียว</span>
                                  <span className="text-muted-foreground text-xs">
                                    สั้น ไม่รกแชท — ใช้ตอนแก้เลขหรือแจ้งซ้ำ
                                  </span>
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  className="flex-col items-start gap-0.5"
                                  onClick={() => resendTracking(order, 'full')}
                                >
                                  <span className="font-medium">ข้อความแจ้งจัดส่งเต็ม</span>
                                  <span className="text-muted-foreground text-xs">
                                    มีเลขบิล คำทักทาย และคำชวนรีวิวของร้าน
                                  </span>
                                </DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                          {order.lineUserId ? (
                            <Badge
                              variant="success"
                              title="ลูกค้าเชื่อม LINE แล้ว จะได้รับแจ้งเตือนอัตโนมัติ"
                            >
                              <Bell className="size-3" /> LINE
                            </Badge>
                          ) : (
                            <Badge
                              variant="muted"
                              title="ลูกค้ายังไม่เคยเปิดใบสรุปในแอป LINE จึงแจ้งเตือนอัตโนมัติไม่ได้"
                            >
                              <BellOff className="size-3" /> ไม่มี
                            </Badge>
                          )}
                        </div>

                        {/* กล่องที่สองขึ้นไป — บิลเดียวแต่แยกส่งหลายกล่อง
                            โชว์เฉพาะตอนมีจริง บิลส่วนใหญ่กล่องเดียวจบ ไม่ต้องกินที่ */}
                        {(order.trackingNumbers || []).slice(1).map((box, i) => (
                          <div key={box} className="flex items-center gap-2 pl-1">
                            <span className="text-muted-foreground text-xs">กล่อง {i + 2}</span>
                            <code className="flex-1 font-mono text-sm">{box}</code>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              className="text-muted-foreground hover:text-destructive"
                              onClick={() => removeTrackingBox(order, box)}
                              aria-label={`เอากล่อง ${box} ออก`}
                            >
                              <Trash2 className="size-4" />
                            </Button>
                          </div>
                        ))}

                        {order.trackingNumber &&
                          (addingBoxFor === order.id ? (
                            <div className="flex items-center gap-2 pl-1">
                              <Input
                                autoFocus
                                placeholder={`เลขกล่องที่ ${(order.trackingNumbers?.length || 1) + 1}`}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') e.currentTarget.blur();
                                  if (e.key === 'Escape') setAddingBoxFor(null);
                                }}
                                onBlur={(e) => {
                                  const v = e.target.value.trim().toUpperCase();
                                  if (v) addTrackingBox(order, v);
                                  else setAddingBoxFor(null);
                                }}
                                className="h-9 flex-1 uppercase"
                              />
                            </div>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-muted-foreground w-fit"
                              onClick={() => setAddingBoxFor(order.id)}
                            >
                              <Plus className="size-4" /> เพิ่มกล่อง
                            </Button>
                          ))}

                        {/* บิลนี้ใช้เลขพัสดุร่วมกับบิลอื่น = แพ็ครวมกล่องเดียว
                            เดิมดูจากหน้านี้ไม่ออก ต้องไล่หาเองว่าเลขซ้ำกับใบไหน
                            ซึ่งเป็นตอนที่จำนวนกล่องกับจำนวนบิลไม่ตรงกันพอดี */}
                        {(() => {
                          const t = order.trackingNumber?.trim().toUpperCase();
                          // ดูจากทุกบิลที่รู้ ไม่ใช่แค่ในช่วง — รวมกับใบเมื่อวานไปแล้ว การ์ดก็ต้องบอกว่ารวมแล้ว
                          const boxMates = t
                            ? (billsByTracking.get(t) ?? [])
                                .filter((o) => o.id !== order.id)
                                .map((o) => o.orderNumber ?? '—')
                            : [];

                          // ใส่เลขเดียวกันแล้ว = รวมกล่องเรียบร้อย
                          if (boxMates.length > 0) {
                            return (
                              <p className="text-primary flex items-center gap-1.5 text-xs">
                                <PackageCheck className="size-3.5 shrink-0" />
                                รวมกล่องเดียวกับ {boxMates.join(', ')}
                              </p>
                            );
                          }

                          // ยังไม่ได้รวม แต่ลูกค้าคนนี้มีบิลอื่นที่ยังไม่ถึงมือ
                          // นี่คือจังหวะที่ต้องตัดสินใจว่าจะแพ็ครวมกล่องไหม
                          const openMates = (
                            openBillsByPerson.get(personOf.get(order.id)!) ?? []
                          ).filter((o) => o.id !== order.id);
                          if (openMates.length === 0) return null;

                          // รวมได้เฉพาะใบที่ยังไม่มีเลขพัสดุ — ใบที่มีเลขอื่นอยู่แล้วคือกล่องที่ส่งออกไปแล้ว
                          // กดรวมไปจะเขียนทับเลขจริงของกล่องนั้น ลูกค้าตามพัสดุใบนั้นไม่ได้อีก
                          const packable = openMates.filter((o) => !o.trackingNumber?.trim());

                          // รวมบิลได้เฉพาะตอนที่ยังไม่มีใบไหนส่งออกไป ทั้งใบนี้และใบที่จะรวมเข้ามา
                          // ต้องยังรอส่ง ไม่มีเลขพัสดุ และออกภายใน 7 วัน — ใบที่ส่งแล้วใช้ "รวมกล่อง" แทน
                          const mergeable =
                            order.status === 'pending' && !order.trackingNumber?.trim() && inMergeWindow(order)
                              ? packable.filter((o) => o.status === 'pending' && inMergeWindow(o))
                              : [];

                          return (
                            <div className="bg-primary/5 flex flex-wrap items-center gap-2 rounded-lg px-3 py-2">
                              <Users className="text-primary size-3.5 shrink-0" />
                              <span className="text-primary text-xs">
                                ลูกค้าคนนี้มีอีก {openMates.length} บิลที่ยังไม่ถึงมือ:{' '}
                                {/* ใส่วันที่ด้วย — ใบที่อยู่นอกช่วงที่เลือกไม่มีในรายการนี้ ต้องรู้ว่าไปหาวันไหน */}
                                {openMates
                                  .map((o) => `${o.orderNumber ?? '—'} (${shortDate(o.created_at)})`)
                                  .join(', ')}
                              </span>
                              {/* กดแล้วยัดเลขพัสดุใบนี้ให้บิลที่เหลือ = ประกาศว่าแพ็ครวมกล่อง
                                  โผล่เฉพาะตอนที่ใบนี้มีเลขแล้ว ไม่งั้นไม่มีอะไรให้คัดลอก */}
                              {order.trackingNumber && packable.length > 0 && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 shrink-0 px-2 text-xs"
                                  disabled={mergingId === order.id}
                                  onClick={() => mergeIntoOneBox(order, packable)}
                                >
                                  {mergingId === order.id ? (
                                    <Loader2 className="size-3 animate-spin" />
                                  ) : (
                                    <PackageCheck className="size-3" />
                                  )}
                                  รวมกล่อง
                                </Button>
                              )}
                              {mergeable.length > 0 && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 shrink-0 px-2 text-xs"
                                  onClick={() => openMergeBills(order, mergeable)}
                                >
                                  <Merge className="size-3" />
                                  รวมบิล
                                </Button>
                              )}
                            </div>
                          );
                        })()}

                        {/* เคลมของบิลนี้ — เห็นจากรายการได้เลยว่าใบไหนมีปลาตาย */}
                        {orderClaims[order.id] && (
                          <div className="bg-destructive/10 flex items-center gap-2 rounded-lg px-3 py-2">
                            <HeartCrack className="text-destructive size-4 shrink-0" />
                            <p className="text-destructive text-sm">
                              เคลม {orderClaims[order.id].dead} ตัว
                              {orderClaims[order.id].refund > 0 &&
                                ` · คืน ฿${orderClaims[order.id].refund.toLocaleString()}`}
                            </p>
                          </div>
                        )}

                        {/* ลูกค้า / ที่อยู่ */}
                        {(order.customerName ||
                          order.customerPhone ||
                          order.customerAddress ||
                          order.lineDisplayName) && (
                          <div className="bg-muted/50 relative rounded-lg px-3 py-2.5 text-sm">
                            {(order.customerName || order.lineDisplayName) && (
                              <p className="pr-24 font-medium">
                                {order.customerName?.trim() || order.lineDisplayName}
                                {/* ชื่อ LINE ต่อท้ายไว้เทียบว่าคุยอยู่กับบัญชีไหน
                                    ไม่ใช่ชื่อสำหรับจ่าหน้ากล่อง เลยทำให้จางกว่าชื่อจริง */}
                                {order.customerName?.trim() && order.lineDisplayName && (
                                  <span className="text-muted-foreground ml-1 text-xs font-normal">
                                    ({order.lineDisplayName})
                                  </span>
                                )}
                              </p>
                            )}
                            {/* ผูกผิดคนได้ง่าย — ร้านเปิดลิงก์เองเพื่อเช็คก่อนส่ง หรือลูกค้ามีไลน์
                                สองบัญชี เปิดลิงก์ด้วยอันหนึ่งแล้วทักแชทด้วยอีกอัน
                                ต้องมีทั้งทางปลด และทางเลือกบัญชีที่ถูกเองโดยไม่ต้องรบกวนลูกค้า */}
                            <div className="mt-0.5 flex items-center gap-2 text-xs">
                              {order.lineUserId ? (
                                <>
                                  <button
                                    type="button"
                                    className="text-muted-foreground hover:text-primary underline underline-offset-2"
                                    onClick={() => openBindDialog(order)}
                                  >
                                    เปลี่ยนบัญชี LINE
                                  </button>
                                  <span className="text-muted-foreground/40">·</span>
                                  <button
                                    type="button"
                                    className="text-muted-foreground hover:text-destructive underline underline-offset-2"
                                    onClick={() => setOrderToUnlink(order)}
                                  >
                                    ปลดการผูก
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  className="text-muted-foreground hover:text-primary underline underline-offset-2"
                                  onClick={() => openBindDialog(order)}
                                >
                                  ผูก LINE
                                </button>
                              )}
                            </div>
                            {order.customerPhone && (
                              <a
                                href={`tel:${order.customerPhone.replace(/[^\d+]/g, '')}`}
                                className="text-muted-foreground hover:text-primary block w-fit hover:underline"
                              >
                                {order.customerPhone}
                              </a>
                            )}
                            {addressDraftFor === order.id ? (
                              <div className="mt-2 space-y-2">
                                <Textarea
                                  autoFocus
                                  rows={3}
                                  value={addressDraft}
                                  onChange={(e) => setAddressDraft(e.target.value)}
                                  placeholder="ชื่อผู้รับ / ที่อยู่ / ตำบล อำเภอ จังหวัด รหัสไปรษณีย์"
                                  className="bg-background text-xs"
                                />
                                <div className="flex gap-2">
                                  <Button
                                    size="sm"
                                    disabled={savingAddress || !addressDraft.trim()}
                                    onClick={() => saveOrderAddress(order)}
                                  >
                                    {savingAddress ? (
                                      <Loader2 className="size-3.5 animate-spin" />
                                    ) : (
                                      <Save className="size-3.5" />
                                    )}
                                    บันทึก
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => setAddressDraftFor(null)}
                                  >
                                    ยกเลิก
                                  </Button>
                                </div>
                              </div>
                            ) : order.customerAddress ? (
                              <button
                                type="button"
                                className="hover:bg-background/60 -mx-1 mt-0.5 block w-full rounded px-1 text-left"
                                onClick={() => {
                                  setAddressDraft(order.customerAddress || '');
                                  setAddressDraftFor(order.id);
                                }}
                              >
                                <span className="text-muted-foreground text-xs leading-relaxed">
                                  {order.customerAddress}
                                </span>
                              </button>
                            ) : (
                              /* ไม่มีที่อยู่แล้วไม่ขึ้นอะไรเลย ร้านต้องเดาเองว่าเพิ่มได้ตรงไหน
                                 ทั้งที่เป็นสิ่งเดียวที่ขวางไม่ให้ส่งของใบนี้ */
                              <Button
                                variant="outline"
                                size="sm"
                                className="mt-1.5 h-7 px-2 text-xs"
                                onClick={() => {
                                  setAddressDraft('');
                                  setAddressDraftFor(order.id);
                                }}
                              >
                                <MapPinOff className="size-3" /> เพิ่มที่อยู่
                              </Button>
                            )}
                            {(order.customerPhone || order.customerAddress) && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="absolute top-2 right-2 h-7 px-2 text-xs"
                                onClick={() => copyAddress(order)}
                              >
                                {copiedAddressId === order.id ? (
                                  <Check className="text-success size-3" />
                                ) : (
                                  <Copy className="size-3" />
                                )}
                                {copiedAddressId === order.id ? 'คัดลอกแล้ว' : 'คัดลอก'}
                              </Button>
                            )}
                          </div>
                        )}

                        <p className="text-muted-foreground text-xs">
                          🐟 {fishCountOf(order.items)} ตัว · 📋 {order.items?.length || 0} รายการ
                          {order.note && <span className="italic"> · 💬 {order.note}</span>}
                        </p>

                        {/* รายละเอียด — พับไว้ให้การ์ดสั้นลงบนมือถือ */}
                        <details className="group">
                          <summary className="text-muted-foreground hover:text-foreground flex cursor-pointer list-none items-center gap-1 text-xs font-medium">
                            <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
                            รายการปลา · ต้นทุน · กำไร
                          </summary>

                          <div className="mt-2 space-y-1">
                            {order.items?.map((item: OrderItem, i: number) => {
                              const itemCost = resolveItemCost(item);
                              return (
                                <div
                                  key={i}
                                  className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs odd:bg-muted/40"
                                >
                                  <div className="flex min-w-0 flex-wrap items-center gap-1">
                                    <span className="truncate">
                                      {item.kind === 'food' ? '🍤 ' : ''}
                                      {item.breedName}
                                    </span>
                                    <Badge
                                      variant={item.kind === 'food' ? 'warning' : 'soft'}
                                      className="shrink-0"
                                    >
                                      {item.quantity}{' '}
                                      {item.kind === 'food'
                                        ? 'ชิ้น'
                                        : `${item.type === 'piece' ? 'ตัว' : item.type === 'pair' ? 'คู่' : 'ชุด'}${
                                            item.type === 'piece' && item.gender !== 'mixed'
                                              ? item.gender === 'male'
                                                ? '(ผู้)'
                                                : '(เมีย)'
                                              : ''
                                          }`}
                                    </Badge>
                                    {(item.freeQty || 0) > 0 && (
                                      <Badge variant="success" className="shrink-0">
                                        แถม {item.freeQty}
                                      </Badge>
                                    )}
                                    {(item.discount || 0) > 0 && (
                                      <Badge variant="warning" className="shrink-0">
                                        ลด {item.discount}
                                      </Badge>
                                    )}
                                  </div>
                                  <div className="text-muted-foreground flex shrink-0 gap-2 tabular-nums">
                                    <span>ทุน {itemCost * item.quantity}</span>
                                    <span className="text-success font-medium">
                                      ขาย{' '}
                                      {item.price * Math.max(0, item.quantity - (item.freeQty || 0)) -
                                        (item.discount || 0)}
                                    </span>
                                  </div>
                                </div>
                              );
                            })}

                            <div className="text-muted-foreground flex items-center justify-between px-2 py-1 text-xs">
                              <span>🚚 ค่าส่งที่เก็บลูกค้า</span>
                              <span className="tabular-nums">฿{shippingFee.toLocaleString()}</span>
                            </div>
                            {(order.discount || 0) > 0 && (
                              <div className="text-warning flex items-center justify-between px-2 py-1 text-xs">
                                <span>💸 ส่วนลดท้ายบิล</span>
                                <span className="tabular-nums">
                                  -฿{(order.discount || 0).toLocaleString()}
                                </span>
                              </div>
                            )}

                            <div className="bg-muted/50 mt-2 space-y-1 rounded-lg px-3 py-2 text-xs">
                              <div className="flex items-center justify-between">
                                <span className="text-muted-foreground">ค่าจัดส่งจริง</span>
                                <button
                                  onClick={() => openEditModal(order)}
                                  className={cn(
                                    'font-medium tabular-nums underline-offset-2 hover:underline',
                                    order.actualShippingFee == null && 'text-warning'
                                  )}
                                >
                                  ฿{actualShipping}
                                  {order.actualShippingFee == null ? ' (ยังไม่ระบุ)' : ''}
                                </button>
                              </div>
                              <div className="flex items-center justify-between">
                                <span className="text-muted-foreground">ต้นทุนสินค้า</span>
                                <span className="tabular-nums">฿{orderCost.toLocaleString()}</span>
                              </div>
                              <Separator className="my-1" />
                              <div className="flex items-center justify-between">
                                <span className="font-medium">กำไรสุทธิ</span>
                                <span
                                  className={cn(
                                    'text-base font-semibold tabular-nums',
                                    orderProfit >= 0 ? 'text-success' : 'text-destructive'
                                  )}
                                >
                                  ฿{orderProfit.toLocaleString()}
                                </span>
                              </div>
                            </div>
                          </div>
                        </details>

                        <Separator />

                        {/* ปุ่มทำงาน */}
                        <div className="flex flex-wrap items-center gap-2">
                          {order.publicToken && (
                            <>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={async () => {
                                  const url = getLiffOrderUrl(order.publicToken!);
                                  const msg = buildOrderLinkMessage({
                                    orderNumber: order.orderNumber || '',
                                    items: order.items || [],
                                    totalFish: order.totalFish || 0,
                                    shippingFee: order.shippingFee ?? 0,
                                    billDiscount: order.discount || 0,
                                    total: order.totalAmount || 0,
                                    url,
                                  });
                                  try {
                                    await navigator.clipboard.writeText(msg);
                                    toast.success('คัดลอกลิงก์ใบสรุปแล้ว');
                                  } catch {
                                    toast.error('คัดลอกไม่สำเร็จ');
                                  }
                                }}
                              >
                                <Copy className="size-3.5" /> ลิงก์ใบสรุป
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                title="ลิงก์สำรองสำหรับลูกค้าที่เปิดลิงก์ LINE ไม่ได้"
                                onClick={async () => {
                                  // สำรองไว้เวลาลูกค้ากดลิงก์ LIFF ไม่ได้ (LINE เก่า / เปิดจากแอปอื่น)
                                  // ลิงก์นี้เปิดในเบราว์เซอร์ไหนก็ได้ แต่จะไม่ผูกบัญชี LINE ให้
                                  try {
                                    await navigator.clipboard.writeText(
                                      getPublicOrderUrl(order.publicToken!)
                                    );
                                    toast.success('คัดลอกลิงก์ธรรมดาแล้ว', {
                                      description:
                                        'เปิดได้ทุกเบราว์เซอร์ แต่จะไม่แจ้งเตือนพัสดุอัตโนมัติ',
                                    });
                                  } catch {
                                    toast.error('คัดลอกไม่สำเร็จ');
                                  }
                                }}
                              >
                                สำรอง
                              </Button>
                            </>
                          )}
                          {/* เคลมเปิดได้เฉพาะบิลที่ส่งของไปแล้ว ปลายังไม่ออกจากร้านก็ยังไม่ตายระหว่างส่ง */}
                          {order.status !== 'pending' && order.status !== 'cancelled' && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-muted-foreground hover:text-destructive"
                              onClick={() => openClaim(order)}
                            >
                              <HeartCrack className="size-3.5" /> เคลม
                            </Button>
                          )}
                          <div className="ml-auto flex gap-2">
                            <Button variant="outline" size="sm" onClick={() => openEditModal(order)}>
                              <Edit2 className="size-3.5" /> แก้ไข
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                              onClick={() => setOrderToDelete(order)}
                            >
                              <Trash2 className="size-3.5" /> ลบ
                            </Button>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </TabsContent>

          {/* ───────── สรุปยอด ───────── */}
          <TabsContent value="dashboard" className="mt-4 space-y-6">
            {/* ภาพรวมการจัดส่ง — วางบนสุดเพราะเป็นเรื่องที่ต้องลงมือทำวันนี้
                ส่วนตัวเลขเงินข้างล่างเป็นเรื่องที่ดูย้อนหลัง */}
            <section className="space-y-2.5">
              <h3 className="text-sm font-medium">การจัดส่ง</h3>
              <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                <Stat
                  label="📦 รอส่ง"
                  value={shipOverview.pending}
                  hint={
                    stalePending.length > 0
                      ? `${stalePending.length} ใบค้างเกิน ${STALE_PENDING_DAYS} วัน`
                      : undefined
                  }
                />
                <Stat label="🚚 กำลังส่ง" value={shipOverview.shipped} />
                <Stat label="✅ ถึงแล้ว" value={shipOverview.delivered} />
                <Stat
                  label="กล่องที่ส่งจริง"
                  value={boxes.size}
                  hint={sharedBoxes.size > 0 ? `รวมกล่อง ${sharedBoxes.size} เลข` : undefined}
                />
              </div>
              {/* บิล ≠ คน ≠ กล่อง — สามตัวนี้ต่างกันได้ และร้านต้องกระทบยอดเองทุกรอบ
                  ("สั่ง 21 คน แต่บิลมี 24") วางเรียงกันเลยจะได้ไม่ต้องนับเอง */}
              <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                <Stat label="จำนวนบิล" value={allOrders.length} />
                <Stat
                  label="จำนวนลูกค้า"
                  value={peopleCount}
                  hint={
                    allOrders.length > peopleCount
                      ? `${allOrders.length - peopleCount} บิลเป็นคนซ้ำ`
                      : undefined
                  }
                />
              </div>

              {stuckOrders.length > 0 && (
                <Card className="border-warning/40 bg-warning/5 p-3">
                  <p className="text-warning flex items-center gap-1.5 text-sm font-medium">
                    <AlertTriangle className="size-4 shrink-0" />
                    ส่งไปเกิน {STUCK_DAYS} วันแล้วยังไม่ถึง ({stuckOrders.length})
                  </p>
                  <div className="mt-2 space-y-1">
                    {stuckOrders.slice(0, 6).map((o) => (
                      <div key={o.id} className="flex items-baseline justify-between gap-2 text-sm">
                        <span className="truncate">
                          {o.orderNumber} · {o.customerName || '—'}
                        </span>
                        <span className="text-warning shrink-0 font-medium">{o.days} วัน</span>
                      </div>
                    ))}
                    {stuckOrders.length > 6 && (
                      <p className="text-muted-foreground text-xs">
                        และอีก {stuckOrders.length - 6} ใบ
                      </p>
                    )}
                  </div>
                </Card>
              )}

              {/* ไม่ใช้สีเตือน — ไม่ใช่เรื่องที่ต้องรีบทำวันนี้เหมือนของที่ค้างกลางทาง
                  แต่ต้องอยู่ติดกับตัวเลขที่มันทำให้เพี้ยน ไม่ใช่ซ่อนไว้หน้าอื่น */}
              {stalePending.length > 0 && (
                <Card className="bg-muted/40 p-3">
                  <p className="text-sm font-medium">
                    ค้าง "รอส่ง" เกิน {STALE_PENDING_DAYS} วัน ({stalePending.length})
                  </p>
                  <p className="text-muted-foreground mt-0.5 text-xs">
                    ไม่มีเลขพัสดุและไม่เคยถูกปิด — ส่วนใหญ่เป็นบิลเก่าก่อนที่ร้านจะใช้ปุ่มสถานะ
                    นับรวมอยู่ในช่อง "รอส่ง" ด้านบน
                  </p>
                  <div className="mt-2 space-y-1">
                    {stalePending.slice(0, 6).map((o) => (
                      <div key={o.id} className="flex items-baseline justify-between gap-2 text-sm">
                        <span className="truncate">
                          {o.orderNumber} · {o.customerName || '—'}
                        </span>
                        <span className="text-muted-foreground shrink-0">{o.days} วัน</span>
                      </div>
                    ))}
                    {stalePending.length > 6 && (
                      <p className="text-muted-foreground text-xs">
                        และอีก {stalePending.length - 6} ใบ
                      </p>
                    )}
                  </div>
                </Card>
              )}

              {avgTransit !== null && (
                <p className="text-muted-foreground text-xs">
                  ส่งถึงมือเฉลี่ย {avgTransit.toFixed(1)} วัน (จาก {transitDays.length} บิลที่ถึงแล้ว)
                </p>
              )}
            </section>

            <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 lg:grid-cols-5">
              <Stat label="จำนวนบิล" value={dashboardStats.totalOrders} />
              <Stat
                label="ปลาตาย / คืนเงิน"
                value={`${dashboardStats.totalDeadFish} ตัว · ฿${dashboardStats.totalRefund.toLocaleString()}`}
                accent={dashboardStats.totalDeadFish > 0 ? 'destructive' : undefined}
              />
              <Stat
                label="ยอดขายรวม"
                value={`฿${dashboardStats.totalSales.toLocaleString()}`}
                accent="success"
              />
              <Stat
                label="กำไรสุทธิ"
                value={`฿${dashboardStats.totalProfit.toLocaleString()}`}
                accent={dashboardStats.totalProfit >= 0 ? 'primary' : 'destructive'}
              />
              <Stat label="จำนวนปลา" value={`${dashboardStats.totalFish} ตัว`} />
              <Stat
                label="เฉลี่ย/บิล"
                value={`฿${Math.round(dashboardStats.avgOrderValue).toLocaleString()}`}
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5 md:grid-cols-3 lg:grid-cols-6">
              {/* ลดไปเท่าไหร่ — ยอดขายหักส่วนลดไปแล้ว ตัวเลขนี้จึงไม่ได้บวกกลับเข้ายอด
                  วางคู่กับของแถมเพราะเป็นของที่ให้ลูกค้าไปฟรีเหมือนกัน */}
              <Stat
                label="💸 ส่วนลดที่ลดไป"
                value={`฿${dashboardStats.totalDiscount.toLocaleString()}`}
                hint={
                  dashboardStats.discountedOrders > 0
                    ? `${dashboardStats.discountedOrders} บิล · หักจากยอดขายแล้ว`
                    : 'ช่วงนี้ยังไม่ได้ลดใคร'
                }
              />
              <Stat
                label="🎁 ของแถมฟรี"
                value={`${dashboardStats.totalFreeQty} ตัว`}
                hint={`มูลค่า ฿${dashboardStats.totalFreeValue.toLocaleString()}`}
              />
              <Stat
                label="🍤 ยอดขายอาหาร"
                value={`฿${dashboardStats.totalFoodSales.toLocaleString()}`}
                hint={`ทุน ฿${dashboardStats.totalFoodCost.toLocaleString()}`}
              />
              <Stat label="🐟 ต้นทุนปลา" value={`฿${dashboardStats.totalFishCost.toLocaleString()}`} />
              <Stat
                label="รายได้ค่าส่ง"
                value={`฿${dashboardStats.totalShippingIncome.toLocaleString()}`}
                hint={`จ่ายจริง ฿${dashboardStats.totalShippingCost.toLocaleString()}`}
              />
              <Stat
                label="กำไรค่าส่ง"
                value={`฿${(dashboardStats.totalShippingIncome - dashboardStats.totalShippingCost).toLocaleString()}`}
                accent="success"
              />
              <Stat
                label="ยอดรวมสุทธิ"
                value={`฿${(dashboardStats.totalSales - dashboardStats.totalFishCost - dashboardStats.totalShippingCost).toLocaleString()}`}
                accent="primary"
              />
            </div>

            {dashboardStats.topBreeds.length > 0 && (
              <section>
                <h3 className="mb-2 font-medium">🏆 สายพันธุ์ขายดี</h3>
                <Card className="gap-0 py-0">
                  <div className="divide-y">
                    {dashboardStats.topBreeds.map((breed: any, idx: number) => {
                      const profit = breed.sales - breed.cost;
                      return (
                        <div key={idx} className="flex items-center gap-3 px-4 py-2.5">
                          <span className="text-muted-foreground w-5 shrink-0 text-sm tabular-nums">
                            {idx + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">{breed.name}</p>
                            <p className="text-muted-foreground text-xs">{breed.qty} รายการ</p>
                          </div>
                          <div className="shrink-0 text-right">
                            <p className="text-sm font-semibold tabular-nums">
                              ฿{breed.sales.toLocaleString()}
                            </p>
                            <p
                              className={cn(
                                'text-xs font-medium tabular-nums',
                                profit >= 0 ? 'text-success' : 'text-destructive'
                              )}
                            >
                              กำไร {profit >= 0 ? '+' : ''}฿{profit.toLocaleString()}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </Card>
              </section>
            )}

            {dashboardStats.topCustomers.length > 0 && (
              <section>
                <h3 className="mb-2 font-medium">👥 ลูกค้าประจำ</h3>
                <Card className="gap-0 py-0">
                  <div className="divide-y">
                    {dashboardStats.topCustomers.map((customer: any, idx: number) => (
                      <div key={idx} className="flex items-center gap-3 px-4 py-2.5">
                        <span className="text-muted-foreground w-5 shrink-0 text-sm tabular-nums">
                          {idx + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">{customer.name}</p>
                          <p className="text-muted-foreground text-xs">
                            {customer.orders} บิล · {customer.totalFish} ตัว
                          </p>
                        </div>
                        <p className="shrink-0 text-sm font-semibold tabular-nums">
                          ฿{customer.totalSpent.toLocaleString()}
                        </p>
                      </div>
                    ))}
                  </div>
                </Card>
              </section>
            )}
          </TabsContent>

          {/* ───────── เคลมปลาตาย ───────── */}
          <TabsContent value="claims" className="mt-4">
            <ClaimsPanel
              from={appliedRange[0]}
              to={appliedRange[1]}
              onChanged={loadClaimTotals}
              key={claimsVersion}
            />
          </TabsContent>

          {/* ───────── สลิป ───────── */}
          <TabsContent value="slips" className="mt-4">
            <PendingSlips
              onConfirmed={() => loadAllOrders(reportPeriod)}
              onChanged={setPendingSlipCount}
            />
          </TabsContent>
        </Tabs>
      </div>

      {/* ───────── แก้ไขออเดอร์ ───────── */}
      <ResponsiveModal
        open={isEditingOrder}
        onOpenChange={(open) => {
          setIsEditingOrder(open);
          if (!open) setEditingOrder(null);
        }}
      >
        <ResponsiveModalContent className="sm:max-w-3xl">
          <ResponsiveModalHeader>
            <ResponsiveModalTitle>
              แก้ไขออเดอร์ {editingOrder?.orderNumber || ''}
            </ResponsiveModalTitle>
          </ResponsiveModalHeader>

          <ResponsiveModalBody className="space-y-4 lg:grid lg:grid-cols-2 lg:gap-5 lg:space-y-0">
            {/* ── ข้อมูลลูกค้า / ที่อยู่จัดส่ง ── */}
            <div className="space-y-3 lg:col-start-1 lg:row-start-1">
              <p className="text-muted-foreground text-sm font-medium">ข้อมูลลูกค้า / ที่อยู่จัดส่ง</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="e-name">ชื่อลูกค้า</Label>
                  <Input id="e-name" value={editName} onChange={(e) => setEditName(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="e-phone">เบอร์โทร</Label>
                  <Input
                    id="e-phone"
                    type="tel"
                    inputMode="tel"
                    value={editPhone}
                    onChange={(e) => setEditPhone(e.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="e-address">ที่อยู่จัดส่ง</Label>
                <Textarea
                  id="e-address"
                  rows={2}
                  value={editAddress}
                  onChange={(e) => setEditAddress(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="e-note">หมายเหตุ</Label>
                <Input id="e-note" value={editNote} onChange={(e) => setEditNote(e.target.value)} />
              </div>
            </div>

            {/* ── ค่าส่ง / ส่วนลด ── */}
            <div className="grid gap-3 sm:grid-cols-2 lg:col-start-1 lg:row-start-2">
              <div className="space-y-1.5">
                <Label htmlFor="e-shipping">ค่าจัดส่งจริง (ต้นทุน)</Label>
                <Input
                  id="e-shipping"
                  type="number"
                  inputMode="numeric"
                  value={editActualShipping}
                  onChange={(e) => setEditActualShipping(e.target.value)}
                  placeholder="ยังไม่ระบุ"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="e-discount">ส่วนลดท้ายบิล</Label>
                <Input
                  id="e-discount"
                  type="number"
                  inputMode="numeric"
                  value={editDiscount}
                  onChange={(e) => setEditDiscount(e.target.value)}
                  placeholder="0"
                />
              </div>
            </div>

            {/* ── รายการปลา ── */}
            <div className="space-y-2 lg:col-start-2 lg:row-span-2 lg:row-start-1">
              <div className="flex items-center justify-between gap-2">
                <Label>รายการสินค้า</Label>
                <Select value="" onValueChange={(v) => v && addEditItem(v)}>
                  <SelectTrigger size="sm" className="w-40">
                    <span className="flex items-center gap-1.5">
                      <Plus className="size-3.5" /> เพิ่มปลา
                    </span>
                  </SelectTrigger>
                  <SelectContent>
                    {breeds.map((breed: Breed) => (
                      <SelectItem key={breed.id} value={breed.id}>
                        {breed.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                {editItems.map((item: OrderItem, idx: number) => {
                  // อาหาร: แก้แค่จำนวน ไม่มีสายพันธุ์/เพศ/ชนิด (กันข้อมูลเพี้ยน)
                  if (item.kind === 'food') {
                    return (
                      <div
                        key={idx}
                        className="bg-warning/8 flex items-center justify-between gap-2 rounded-lg border p-3"
                      >
                        <span className="min-w-0 truncate text-sm font-medium">
                          🍤 {item.breedName}
                        </span>
                        <div className="flex shrink-0 items-center gap-2">
                          <Input
                            type="number"
                            min="1"
                            value={item.quantity === 0 ? '' : item.quantity}
                            onChange={(e) =>
                              updateEditItem(idx, 'quantity', Math.max(1, parseInt(e.target.value) || 1))
                            }
                            className="h-9 w-16 text-center"
                          />
                          <span className="w-16 text-right text-sm font-semibold tabular-nums">
                            ฿{(item.price * item.quantity).toLocaleString()}
                          </span>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="ลบรายการ"
                            className="text-muted-foreground hover:text-destructive"
                            onClick={() => removeEditItem(idx)}
                          >
                            <X className="size-4" />
                          </Button>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div key={idx} className="space-y-2.5 rounded-lg border p-3">
                      <div className="flex items-center gap-2">
                        <Select
                          value={item.breedId}
                          onValueChange={(v) => updateEditItem(idx, 'breedId', v)}
                        >
                          <SelectTrigger size="sm" className="min-w-0 flex-1">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {breeds.map((b: Breed) => (
                              <SelectItem key={b.id} value={b.id}>
                                {b.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label="ลบรายการ"
                          className="text-muted-foreground hover:text-destructive shrink-0"
                          onClick={() => removeEditItem(idx)}
                        >
                          <X className="size-4" />
                        </Button>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-1">
                          <Label className="text-muted-foreground text-xs">หน่วยขาย</Label>
                          <Select value={item.type} onValueChange={(v) => updateEditItem(idx, 'type', v)}>
                            <SelectTrigger size="sm" className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="piece">ตัว</SelectItem>
                              <SelectItem value="pair">คู่</SelectItem>
                              <SelectItem value="set">ชุด</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        {item.type === 'piece' && (
                          <div className="space-y-1">
                            <Label className="text-muted-foreground text-xs">เพศ</Label>
                            <Select
                              value={item.gender || 'mixed'}
                              onValueChange={(v) => updateEditItem(idx, 'gender', v)}
                            >
                              <SelectTrigger size="sm" className="w-full">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="male">ผู้</SelectItem>
                                <SelectItem value="female">เมีย</SelectItem>
                                <SelectItem value="mixed">รวม</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <div className="space-y-1">
                          <Label className="text-muted-foreground text-xs">จำนวน</Label>
                          <Input
                            type="number"
                            min="1"
                            placeholder="1"
                            value={item.quantity === 0 ? '' : item.quantity}
                            onChange={(e) => {
                              const val = parseInt(e.target.value);
                              updateEditItem(idx, 'quantity', isNaN(val) ? 0 : Math.max(0, val));
                            }}
                            className="h-9 text-center"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-muted-foreground text-xs">แถม</Label>
                          <Input
                            type="number"
                            min="0"
                            placeholder="0"
                            value={item.freeQty || ''}
                            onChange={(e) => updateEditItem(idx, 'freeQty', parseInt(e.target.value) || 0)}
                            className="h-9 text-center"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-muted-foreground text-xs">หน่วยละ</Label>
                          <div className="bg-muted flex h-9 items-center justify-center rounded-md text-sm font-medium tabular-nums">
                            ฿{item.price.toLocaleString()}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {editItems.length === 0 && (
                  <p className="text-muted-foreground py-4 text-center text-sm">ยังไม่มีรายการ</p>
                )}
              </div>
            </div>
          </ResponsiveModalBody>

          <ResponsiveModalFooter className="space-y-2">
            {/* ยอดรวมสด — เห็นผลก่อนบันทึก */}
            {editingOrder &&
              (() => {
                const itemsTotal = editItems.reduce(
                  (s, it) => s + (it.price * Math.max(0, it.quantity - (it.freeQty || 0)) - (it.discount || 0)),
                  0
                );
                // clamp เหมือนตอนบันทึกจริง ตัวเลขที่เห็นก่อนกดต้องตรงกับที่จะถูกเก็บ
                const grand = Math.max(
                  0,
                  itemsTotal - (Number(editDiscount) || 0) + (editingOrder.shippingFee ?? 60)
                );
                return (
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground text-sm">
                      ยอดรวมใหม่ (รวมค่าส่ง ฿{editingOrder.shippingFee ?? 60})
                    </span>
                    <span className="text-primary text-xl font-semibold tabular-nums">
                      ฿{grand.toLocaleString()}
                    </span>
                  </div>
                );
              })()}

            <div className="grid grid-cols-2 gap-2">
              <Button
                variant="outline"
                size="lg"
                onClick={() => {
                  const billAccount =
                    editingOrder?.paymentStatus !== 'unpaid' && editingOrder?.paymentAccountId
                      ? payAccounts.find((a) => a.id === editingOrder.paymentAccountId)
                      : payAccounts.find((a) => a.id === activeAccountId);
                  const messageAccount = billAccount
                    ? {
                        id: billAccount.id,
                        bank_name: billAccount.bank_name,
                        account_number: billAccount.account_number || '',
                        account_name: billAccount.account_name || '',
                        shipping_fee: bankInfo?.shipping_fee ?? 60,
                      }
                    : null;

                  const message = buildOrderMessage({
                    items: editItems,
                    totalFish: editItems.reduce(
                      (s, it) =>
                        s + (it.type === 'piece' ? it.quantity : it.type === 'pair' ? it.quantity * 2 : it.quantity * 3),
                      0
                    ),
                    shippingFee: editingOrder?.shippingFee ?? 60,
                    billDiscount: Number(editDiscount) || 0,
                    // เลขบัญชีต้องตรงกับที่ลูกค้าเห็นในใบสรุป ไม่งั้นบอกคนละบัญชีกับหน้าเว็บ
                    //
                    // กฎเดียวกับ get_public_order: จ่ายแล้วยึดบัญชีที่ผูกกับบิล
                    // ยังไม่จ่ายใช้บัญชีที่รับเงินอยู่ตอนนี้ — ตกไปที่ settings เฉพาะตอนยังไม่มีบัญชีเลย
                    bankInfo: messageAccount ?? bankInfo,
                    customerName: editName,
                    customerPhone: editPhone,
                    customerAddress: editAddress,
                    note: editNote,
                  });
                  if (message) {
                    navigator.clipboard.writeText(message).then(() => {
                      setEditCopySuccess(true);
                      toast.success('คัดลอกข้อความแล้ว!');
                      setTimeout(() => setEditCopySuccess(false), 2000);
                    });
                  }
                }}
              >
                {editCopySuccess ? <Check className="size-4" /> : <Copy className="size-4" />}
                {editCopySuccess ? 'คัดลอกแล้ว' : 'คัดลอกข้อความ'}
              </Button>
              <Button size="lg" onClick={updateOrder}>
                <Save className="size-4" /> บันทึก
              </Button>
            </div>
          </ResponsiveModalFooter>
        </ResponsiveModalContent>
      </ResponsiveModal>

      {/* ───────── ยืนยันลบบิล ───────── */}
      {/* ───────── เคลมปลาตาย ───────── */}
      <Dialog open={!!claimOrder} onOpenChange={(open) => !open && setClaimOrder(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>บันทึกเคลมปลาตาย</DialogTitle>
            <DialogDescription>
              เก็บไว้ดูว่าแต่ละช่วงตายกี่ตัว บิลไหนบ้าง และหักเงินที่คืนออกจากกำไรให้
            </DialogDescription>
          </DialogHeader>

          {claimOrder && (
            <div className="bg-muted/50 flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-sm">
              <div className="min-w-0">
                <span className="text-primary font-medium">{claimOrder.orderNumber}</span>
                {claimOrder.customerName && (
                  <span className="text-muted-foreground ml-2 text-xs">{claimOrder.customerName}</span>
                )}
              </div>
              <span className="shrink-0 font-semibold tabular-nums">
                ฿{(claimOrder.totalAmount || 0).toLocaleString()}
              </span>
            </div>
          )}

          <div className="space-y-3">
            {/* ตารางต่อสายพันธุ์ — บิลหนึ่งตายได้หลายพันธุ์ กรอกทีเดียวจบ ไม่ต้องเปิดกล่องซ้ำ */}
            <div className="space-y-2">
              <div className="text-muted-foreground grid grid-cols-[1fr_5rem_6rem] gap-2 text-xs">
                <span>สายพันธุ์ในบิลนี้</span>
                <span className="text-center">ตาย (ตัว)</span>
                <span className="text-center">คืนเงิน (฿)</span>
              </div>

              {breedsOf(claimOrder).map((name) => (
                <div key={name} className="grid grid-cols-[1fr_5rem_6rem] items-center gap-2">
                  <span className="truncate text-sm" title={name}>
                    {name}
                  </span>
                  <Input
                    type="number"
                    min="0"
                    inputMode="numeric"
                    className="text-center"
                    value={claimRows[name]?.qty ?? ''}
                    onChange={(e) => setClaimRow(name, 'qty', e.target.value)}
                    placeholder="0"
                    aria-label={`จำนวนที่ตายของ ${name}`}
                  />
                  <Input
                    type="number"
                    min="0"
                    inputMode="numeric"
                    className="text-center"
                    value={claimRows[name]?.refund ?? ''}
                    onChange={(e) => setClaimRow(name, 'refund', e.target.value)}
                    placeholder="0"
                    aria-label={`เงินคืนของ ${name}`}
                    // ยังไม่ได้ใส่จำนวนตาย ก็ยังไม่มีอะไรให้คืน
                    disabled={!(Number(claimRows[name]?.qty) > 0)}
                  />
                </div>
              ))}

              {breedsOf(claimOrder).length === 0 && (
                <p className="text-muted-foreground text-sm">บิลนี้ไม่มีรายการปลา</p>
              )}
            </div>

            {claimDraftTotals().dead > 0 && (
              <div className="bg-muted/50 flex items-center justify-between rounded-lg px-3 py-2 text-sm">
                <span className="text-muted-foreground">รวมที่จะบันทึก</span>
                <span className="font-medium">
                  ตาย {claimDraftTotals().dead} ตัว
                  {claimDraftTotals().refund > 0 &&
                    ` · คืน ฿${claimDraftTotals().refund.toLocaleString()}`}
                </span>
              </div>
            )}

            <p className="text-muted-foreground text-xs">
              ส่งปลาชดเชยแทนเงิน ก็ปล่อยคืนเงินเป็น 0 ได้ จำนวนตัวยังถูกนับอยู่
            </p>

            <div className="space-y-1.5">
              <Label htmlFor="claim-note">หมายเหตุ</Label>
              <Input
                id="claim-note"
                value={claimNote}
                onChange={(e) => setClaimNote(e.target.value)}
                placeholder="เช่น ส่งช้า อากาศร้อน (ไม่ใส่ก็ได้)"
              />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setClaimOrder(null)} disabled={savingClaim}>
              ยกเลิก
            </Button>
            <Button onClick={saveClaim} disabled={savingClaim}>
              {savingClaim ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
              บันทึกเคลม
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ───────── ผูกบัญชี LINE ให้บิล ───────── */}
      <Dialog open={!!orderToBind} onOpenChange={(open) => !open && setOrderToBind(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>ผูกบัญชี LINE</DialogTitle>
            <DialogDescription>
              เลือกจากคนที่เคยทักมาหาร้าน — บัญชีที่เลือกจะได้รับแจ้งเตือนของบิลนี้
            </DialogDescription>
          </DialogHeader>

          {orderToBind && (
            <div className="bg-muted/50 space-y-1 rounded-lg px-3 py-2.5 text-sm">
              <p className="text-primary font-medium">{orderToBind.orderNumber}</p>
              <p className="text-muted-foreground text-xs">
                {orderToBind.lineUserId
                  ? `ตอนนี้ผูกกับ ${orderToBind.lineDisplayName || 'บัญชี LINE ที่ไม่ทราบชื่อ'}`
                  : 'ยังไม่ได้ผูกกับบัญชีไหน'}
              </p>
            </div>
          )}

          <SearchInput
            value={contactSearch}
            onChange={setContactSearch}
            placeholder="ค้นหาชื่อ LINE…"
          />

          {loadingContacts ? (
            <div className="flex justify-center py-8">
              <Loader2 className="text-muted-foreground size-5 animate-spin" />
            </div>
          ) : contacts.length === 0 ? (
            /* ตารางเริ่มจากว่าง และเติมย้อนหลังไม่ได้ — LINE ไม่ให้ดึงรายชื่อเพื่อน
               ต้องบอกให้ชัดว่ารออะไรอยู่ ไม่ใช่ปล่อยให้คิดว่าระบบพัง */
            <p className="text-muted-foreground py-6 text-center text-sm">
              ยังไม่มีใครทักเข้ามาหลังเปิดระบบนี้
              <br />
              <span className="text-xs">ให้ลูกค้าทักมาสักข้อความ แล้วชื่อจะขึ้นที่นี่เอง</span>
            </p>
          ) : (
            <div className="-mx-1 max-h-72 space-y-1 overflow-y-auto px-1">
              {contacts
                .filter((c) =>
                  (c.displayName || '').toLowerCase().includes(contactSearch.trim().toLowerCase())
                )
                .map((c) => {
                  const current = c.lineUserId === orderToBind?.lineUserId;
                  return (
                    <button
                      key={c.lineUserId}
                      type="button"
                      disabled={current || !!bindingId}
                      onClick={() => bindLine(c)}
                      className={cn(
                        'flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left',
                        current ? 'border-primary bg-primary/5' : 'hover:bg-muted/50'
                      )}
                    >
                      {c.pictureUrl ? (
                        <img
                          src={c.pictureUrl}
                          alt=""
                          className="size-8 shrink-0 rounded-full object-cover"
                        />
                      ) : (
                        <span className="bg-muted size-8 shrink-0 rounded-full" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">
                          {c.displayName || 'ไม่ทราบชื่อ'}
                        </span>
                        <span className="text-muted-foreground block text-xs">
                          ทักมา {sinceText(c.lastMessageAt)}
                        </span>
                      </span>
                      {current ? (
                        <Check className="text-primary size-4 shrink-0" />
                      ) : bindingId === c.lineUserId ? (
                        <Loader2 className="text-muted-foreground size-4 shrink-0 animate-spin" />
                      ) : null}
                    </button>
                  );
                })}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* ───────── ปลดการผูก LINE ───────── */}
      <Dialog open={!!orderToUnlink} onOpenChange={(open) => !open && setOrderToUnlink(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>ปลดการผูก LINE?</DialogTitle>
            <DialogDescription>
              บิลจะหยุดส่งแจ้งเตือนหาบัญชีนี้ และคนถัดไปที่เปิดลิงก์จะผูกแทน
            </DialogDescription>
          </DialogHeader>

          {orderToUnlink && (
            <div className="bg-muted/50 space-y-1 rounded-lg px-3 py-2.5 text-sm">
              <p className="text-primary font-medium">{orderToUnlink.orderNumber}</p>
              <p className="text-muted-foreground">
                ผูกอยู่กับ {orderToUnlink.lineDisplayName || 'บัญชี LINE ที่ไม่ทราบชื่อ'}
              </p>
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setOrderToUnlink(null)}>
              ยกเลิก
            </Button>
            <Button variant="destructive" onClick={unlinkLine}>
              ปลดการผูก
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!orderToDelete} onOpenChange={(open) => !open && setOrderToDelete(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>ลบบิลนี้?</DialogTitle>
            <DialogDescription>ลบแล้วกู้คืนไม่ได้ ยอดขายและกำไรของช่วงนี้จะเปลี่ยนตามด้วย</DialogDescription>
          </DialogHeader>

          {orderToDelete && (
            <div className="bg-muted/50 space-y-1 rounded-lg px-3 py-2.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-primary font-medium">{orderToDelete.orderNumber}</span>
                <span className="font-semibold tabular-nums">
                  ฿{(orderToDelete.totalAmount || 0).toLocaleString()}
                </span>
              </div>
              {orderToDelete.customerName && (
                <p className="text-muted-foreground">{orderToDelete.customerName}</p>
              )}
              <p className="text-muted-foreground text-xs">
                {new Date(orderToDelete.created_at).toLocaleString('th-TH', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}{' '}
                · {orderToDelete.items?.length || 0} รายการ
              </p>
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setOrderToDelete(null)} disabled={deleting}>
              ยกเลิก
            </Button>
            <Button variant="destructive" onClick={deleteOrder} disabled={deleting}>
              {deleting ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
              ลบบิล
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ───────── รวมบิล ───────── */}
      <Dialog open={!!mergeBills} onOpenChange={(open) => !open && !mergingBills && setMergeBills(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>รวมเป็นบิลเดียว?</DialogTitle>
            <DialogDescription>
              รายการปลา ยอดที่จ่ายแล้ว และสลิป ย้ายเข้าบิล {mergeBills?.order.orderNumber} ส่วนบิลที่รวมเข้ามาจะถูกยกเลิก
              ย้อนกลับไม่ได้
            </DialogDescription>
          </DialogHeader>

          {mergeBills && (
            <div className="space-y-3 text-sm">
              <div className="bg-muted/50 space-y-1 rounded-lg px-3 py-2.5">
                <p className="text-muted-foreground text-xs">บิลที่จะรวมเข้ามา</p>
                {mergeBills.mates.map((m) => (
                  <p key={m.id} className="font-medium">
                    {m.orderNumber ?? '—'}{' '}
                    <span className="text-muted-foreground font-normal">({shortDate(m.created_at)})</span>
                  </p>
                ))}
              </div>

              {mergeBills.error ? (
                <p className="bg-warning/10 text-warning rounded-lg px-3 py-2 text-xs">{mergeBills.error}</p>
              ) : !mergeBills.preview ? (
                <div className="flex justify-center py-3">
                  <Loader2 className="text-muted-foreground size-5 animate-spin" />
                </div>
              ) : (
                (() => {
                  const p = mergeBills.preview;
                  const total = p.total_amount ?? 0;
                  const paid = p.paid_amount ?? 0;
                  const overpaid = p.overpaid ?? 0;
                  return (
                    <div className="space-y-1.5">
                      <div className="text-muted-foreground flex justify-between">
                        <span>รายการ</span>
                        <span className="text-foreground">
                          {p.items} รายการ · {p.total_fish} ตัว
                        </span>
                      </div>
                      <div className="text-muted-foreground flex justify-between">
                        <span>ค่าส่ง (คิดครั้งเดียว)</span>
                        <span className="text-foreground tabular-nums">
                          {p.shipping_fee ? `฿${p.shipping_fee.toLocaleString()}` : 'ฟรี'}
                        </span>
                      </div>
                      {(p.discount ?? 0) > 0 && (
                        <div className="text-muted-foreground flex justify-between">
                          <span>ส่วนลด</span>
                          <span className="text-foreground tabular-nums">
                            -฿{(p.discount ?? 0).toLocaleString()}
                          </span>
                        </div>
                      )}
                      <Separator className="my-2" />
                      <div className="flex items-center justify-between">
                        <span className="font-medium">ยอดรวมใหม่</span>
                        <span className="text-primary text-lg font-semibold tabular-nums">
                          ฿{total.toLocaleString()}
                        </span>
                      </div>
                      {paid > 0 && (
                        <div className="text-muted-foreground flex justify-between">
                          <span>จ่ายแล้ว</span>
                          <span className="text-foreground tabular-nums">฿{paid.toLocaleString()}</span>
                        </div>
                      )}
                      {/* จ่ายแยกมาแล้วทั้งสองใบ ค่าส่งที่ตัดออกกลายเป็นเงินเกิน — ต้องเห็นก่อนกด */}
                      {overpaid > 0 ? (
                        <p className="bg-warning/10 text-warning rounded-lg px-3 py-2 text-xs">
                          ลูกค้าจ่ายเกินมา ฿{overpaid.toLocaleString()} — คืนเงินหรือหักรอบหน้า
                        </p>
                      ) : (
                        paid > 0 &&
                        total > paid && (
                          <div className="text-warning flex justify-between font-medium">
                            <span>ค้างจ่าย</span>
                            <span className="tabular-nums">฿{(total - paid).toLocaleString()}</span>
                          </div>
                        )
                      )}
                    </div>
                  );
                })()
              )}

              <p className="text-muted-foreground text-xs">
                ไม่ส่งข้อความหาลูกค้า — กดคัดลอกลิงก์ใบสรุปของบิลนี้ส่งให้ลูกค้าเองได้
              </p>
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setMergeBills(null)} disabled={mergingBills}>
              ยกเลิก
            </Button>
            <Button onClick={confirmMergeBills} disabled={mergingBills || !mergeBills?.preview}>
              {mergingBills ? <Loader2 className="size-4 animate-spin" /> : <Merge className="size-4" />}
              รวมบิล
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ───────── ดูสลิป ───────── */}
      <Dialog open={!!slipModalUrl} onOpenChange={(open) => !open && setSlipModalUrl(null)}>
        <DialogContent className="max-w-[min(32rem,calc(100%-2rem))] bg-transparent p-0 shadow-none">
          <DialogTitle className="sr-only">สลิปโอนเงิน</DialogTitle>
          {slipModalUrl === 'loading' ? (
            <div className="flex h-56 items-center justify-center">
              <Loader2 className="size-8 animate-spin text-white" />
            </div>
          ) : slipModalUrl ? (
            <img
              src={slipModalUrl}
              alt="สลิปโอนเงิน"
              className="max-h-[85dvh] w-full rounded-xl object-contain"
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Layout>
  );
}
