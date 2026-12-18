import { createContext, useContext } from 'react';

// Shared state for every screen: the data, and ways to open the job panels.
export const DeskContext = createContext(null);
export const useDesk = () => useContext(DeskContext);

// What "needs you" means, used by the menu counts and the Today board.
export const needsWorker = (j) => j.status === 'new';
export const outNow = (j) => j.status === 'assigned' || j.status === 'in_progress';
export const moneyOwed = (j) => j.status === 'done' && (j.payment_status === 'unpaid' || j.payment_status === 'part_paid');
// "(on job 9)" next to a worker who is already out, so nobody gets double-booked.
export function busyNote(jobs, workerId, exceptJobId) {
  const other = jobs.find((j) => j.professional_id === workerId && j.id !== exceptJobId && outNow(j));
  return other ? ` (busy on job ${other.job_number})` : '';
}
export const owedAmount =(j) => Math.max(0, Number(j.final_price ?? 0) - Number(j.amount_received ?? 0));
