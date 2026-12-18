// Jobs happen in Nepal, the team works from Australia: every time on the
// page is Sauraha time unless it says otherwise. Nepal has no daylight saving,
// so it is always UTC+05:45.
export const NEPAL_TZ = 'Asia/Kathmandu';
const NEPAL_OFFSET = '+05:45';

const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: NEPAL_TZ, hour: 'numeric', minute: '2-digit', hour12: true });
const dayFmt = new Intl.DateTimeFormat('en-GB', { timeZone: NEPAL_TZ, weekday: 'short', day: 'numeric', month: 'short' });
const dateKeyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: NEPAL_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const localTimeFmt = new Intl.DateTimeFormat('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true });

export const nepalTime = (d) => timeFmt.format(new Date(d)).replace(' ', '').toLowerCase();
export const nepalDay = (d) => dayFmt.format(new Date(d));
export const nepalDateKey = (d) => dateKeyFmt.format(new Date(d));
export const localTime = (d) => localTimeFmt.format(new Date(d)).replace(' ', '').toLowerCase();

// inSentence: "wanted today, 3pm" instead of "Today, 3pm" at the start of a cell.
export function nepalWhen(d, inSentence = false) {
  if (!d) return '';
  const key = nepalDateKey(d);
  const today = nepalDateKey(Date.now());
  const tomorrow = nepalDateKey(Date.now() + 86400000);
  const yesterday = nepalDateKey(Date.now() - 86400000);
  const label = key === today ? 'Today' : key === tomorrow ? 'Tomorrow' : key === yesterday ? 'Yesterday' : nepalDay(d);
  const word = inSentence && /^(Today|Tomorrow|Yesterday)$/.test(label) ? label.toLowerCase() : label;
  return `${word}, ${nepalTime(d)}`;
}

export function ago(d) {
  const mins = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return nepalDay(d);
}

// <input type="datetime-local"> works in the browser's own time zone; here it
// means Nepal time, so convert explicitly both ways.
export function toNepalInput(d) {
  if (!d) return '';
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: NEPAL_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(d)).map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
export const fromNepalInput = (value) => (value ? new Date(`${value}:00${NEPAL_OFFSET}`).toISOString() : null);

const rs = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
export const money = (n) => (n === null || n === undefined || n === '' ? '—' : `Rs ${rs.format(Number(n))}`);

// Same rule as the database: Nepali mobiles become +97798XXXXXXXX, anything
// else (a landline such as 056-580123) is kept as typed.
export function cleanPhone(value) {
  const raw = (value ?? '').trim();
  if (!raw) return null;
  const digits = raw.replace(/[०-९]/g, (c) => String('०१२३४५६७८९'.indexOf(c))).replace(/\D/g, '');
  const local = digits.length === 13 && digits.startsWith('977') ? digits.slice(3) : digits;
  return /^(97|98)\d{8}$/.test(local) ? `+977${local}` : raw;
}
export const isMobile = (value) => /^\+977(97|98)\d{8}$/.test(cleanPhone(value) ?? '');
export const showPhone = (p) => (p && p.startsWith('+977') ? `${p.slice(4, 7)} ${p.slice(7, 10)} ${p.slice(10)}` : p ?? '');
export const telLink = (p) => `tel:${(p ?? '').replace(/[^\d+]/g, '')}`;
export const whatsappLink = (p) => (p && p.startsWith('+977') ? `https://wa.me/${p.slice(1)}` : null);

export const STATUS = {
  new: { label: 'Needs a worker', tone: 'attention' },
  assigned: { label: 'Worker sent', tone: 'info' },
  in_progress: { label: 'Working', tone: 'info' },
  done: { label: 'Done', tone: 'done' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
};
export const PAYMENT = {
  unpaid: { label: 'Not paid', tone: 'attention' },
  part_paid: { label: 'Part paid', tone: 'attention' },
  paid: { label: 'Paid', tone: 'done' },
  waived: { label: 'No charge', tone: 'muted' },
};
export const URGENCY = { normal: 'When convenient', today: 'Today', emergency: 'Emergency' };
export const CLIENT_KINDS = { hotel: 'Hotel', restaurant: 'Restaurant', home: 'Home', shop: 'Shop', office: 'Office', other: 'Other' };
export const PAID_VIA = { cash: 'Cash', esewa: 'eSewa', khalti: 'Khalti', bank: 'Bank', other: 'Other' };
