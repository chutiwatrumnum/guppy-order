// เชื่อมกับ LINE ผ่าน LIFF
//
// LIFF ID ไม่ใช่ความลับ — มันโผล่ใน URL ที่ลูกค้าเห็นอยู่แล้ว
// (ต่างจาก channel secret / access token ที่ห้ามอยู่ฝั่งเบราว์เซอร์)
export const LIFF_ID = '2010766267-xz9flUvC';

/** ลิงก์ที่เปิดใบสรุปข้างในแอป LINE — ใช้ลิงก์นี้เวลาส่งให้ลูกค้า */
export function getLiffOrderUrl(token: string): string {
  return `https://liff.line.me/${LIFF_ID}/o/${token}`;
}

// init ถูกเรียกจาก 2 ที่: ตอนบูตแอป (เพื่อจัดการ liff.state) และตอนดึง userId
// เก็บ promise ไว้ใช้ซ้ำ จะได้ init จริงครั้งเดียว
let initPromise: Promise<typeof import('@line/liff').default> | null = null;

export function ensureLiffInit() {
  if (!initPromise) {
    initPromise = (async () => {
      const liff = (await import('@line/liff')).default;
      await liff.init({ liffId: LIFF_ID });
      return liff;
    })();
  }
  return initPromise;
}

export interface LineProfile {
  userId: string;
  displayName: string | null;
}

/**
 * คืนโปรไฟล์ LINE ถ้าเปิดอยู่ในแอป LINE ไม่งั้นคืน null
 *
 * ตั้งใจให้ "เงียบ" เมื่อเปิดนอก LINE — หน้าใบสรุปต้องใช้งานได้ตามปกติ
 * ถ้าลูกค้าเปิดในเบราว์เซอร์ธรรมดา แค่ไม่ได้โปรไฟล์เท่านั้น ไม่ควรเด้ง login ใส่หน้าเขา
 */
export async function getLineProfile(): Promise<LineProfile | null> {
  try {
    const liff = await ensureLiffInit();

    // เปิดนอกแอป LINE → ไม่ต้องบังคับให้ล็อกอิน
    if (!liff.isInClient()) return null;
    if (!liff.isLoggedIn()) return null;

    const profile = await liff.getProfile();
    if (!profile.userId) return null;

    return { userId: profile.userId, displayName: profile.displayName || null };
  } catch (err) {
    // LIFF พังไม่ควรทำให้ใบสรุปเปิดไม่ได้ — บันทึกไว้เฉย ๆ แล้วไปต่อ
    console.warn('LIFF getProfile failed:', err);
    return null;
  }
}


/**
 * ลิงก์เพิ่มร้านเป็นเพื่อน
 *
 * basic id ของ OA ไม่ใช่ความลับเหมือน LIFF_ID — ใครเปิดโปรไฟล์ร้านในไลน์ก็เห็น
 * ไม่ได้ใช้ FARM.lineUrl เพราะช่องนั้นเป็นลิงก์การตลาดของหน้า /farm
 * เติมเข้าไปแล้วปุ่มจะโผล่ที่หน้านั้นด้วย ซึ่งเป็นคนละเรื่องกับตรงนี้
 */
export const OA_ADD_FRIEND_URL = 'https://line.me/R/ti/p/@062hefzm';

/**
 * คนที่เปิดหน้านี้อยู่ แอดร้านเป็นเพื่อนหรือยัง
 *
 * เปิด LIFF ไม่ต้องเป็นเพื่อนก็เปิดได้ แต่ push ต้องเป็นเพื่อน
 * บิลจึงผูกกับบัญชีที่ส่งข้อความไปไม่ถึงได้ โดยที่ไม่มีใครรู้ตัวเลยสักฝั่ง
 * เพราะ LINE ตอบ 200 ให้ push ที่ส่งหาคนที่ไม่ได้เป็นเพื่อน แล้วทิ้งข้อความนั้นเงียบ ๆ
 * (บิล B20261122-0624 — ร้านกดแจ้งสองรอบ ลูกค้าไม่ได้อะไรสักข้อความแล้วมาถามเองในแชท)
 *
 * null = ถามไม่ได้ (เปิดนอกแอป LINE หรือ LIFF channel ยังไม่ได้ลิงก์กับ OA)
 * ต้องแยกจาก false ให้ขาด — ขึ้นแถบ "ยังไม่ได้แอด" ใส่คนที่แอดแล้ว
 * คือหน้าเว็บโกหกใส่ลูกค้า ซึ่งแย่กว่าไม่เตือนอะไรเลย
 */
export async function getLineFriendship(): Promise<boolean | null> {
  try {
    const liff = await ensureLiffInit();

    if (!liff.isInClient()) return null;
    if (!liff.isLoggedIn()) return null;

    const { friendFlag } = await liff.getFriendship();
    return friendFlag;
  } catch (err) {
    console.warn('LIFF getFriendship failed:', err);
    return null;
  }
}

/**
 * ปิดหน้าต่าง LIFF กลับไปที่แชท — คืน false ถ้าปิดให้ไม่ได้
 *
 * เปิดในเบราว์เซอร์ธรรมดาปิดแท็บแทนลูกค้าไม่ได้ (window.close ใช้ได้เฉพาะแท็บที่สคริปต์เปิดเอง)
 * คนเรียกต้องมีทางลงให้ลูกค้าเองเมื่อได้ false
 */
export async function closeLiffWindow(): Promise<boolean> {
  try {
    const liff = await ensureLiffInit();
    if (!liff.isInClient()) return false;
    liff.closeWindow();
    return true;
  } catch (err) {
    console.warn('LIFF closeWindow failed:', err);
    return false;
  }
}
