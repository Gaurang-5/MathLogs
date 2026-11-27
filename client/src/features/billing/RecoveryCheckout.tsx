import { useState } from 'react';
import { TeacherButton, TeacherSurface } from '../../components/teacher-ui';
import { api } from '../../utils/api';
import { buildRazorpayOptions, type OrderCheckoutSession, type RazorpayCheckoutResult } from './checkout';
import { reportCheckoutRecoverySignal } from './recoverySignals';

export function RecoveryCheckout({loadProvider,onPaid}:{loadProvider:()=>Promise<boolean>;onPaid:()=>Promise<void>}) {
  const id = new URLSearchParams(window.location.search).get('recovery');
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  if (!id) return null;
  const resume = async () => {
    setBusy(true);setMessage('Checking the original payment…');
    try {
      const session = await api.post<OrderCheckoutSession>(`/integrations/recovery/cases/${encodeURIComponent(id)}/checkout`, {});
      if (session.mode !== 'ORDER' || !(await loadProvider()) || !window.Razorpay) throw new Error('Payment gateway could not be opened.');
      const payment = new window.Razorpay({
        ...buildRazorpayOptions(session, {}, async (result:RazorpayCheckoutResult) => {
          try { await api.post('/billing/verify', result);setMessage('Payment verified. Recovery will stop.');await onPaid(); }
          catch { setMessage('Payment verification is pending. Do not pay again; contact support with your payment ID.'); }
          finally { setBusy(false); }
        }),
        description:'Resume your original MathLogs payment',
        modal:{ondismiss:()=>{void reportCheckoutRecoverySignal(session,'CHECKOUT_DISMISSED');setBusy(false);setMessage('Checkout closed. No payment has been confirmed here.');}}
      });
      payment.on('payment.failed', result=>{void reportCheckoutRecoverySignal(session,'CLIENT_PAYMENT_FAILED',result);setBusy(false);setMessage(result.error?.description||'Payment failed. Please review the payment method.');});
      setMessage('Review the amount in Razorpay before paying.');payment.open();
    } catch (error) { setBusy(false);setMessage(error instanceof Error?error.message:'Could not resume payment.'); }
  };
  return <TeacherSurface className="p-6 space-y-3"><h2 className="text-lg font-semibold text-app-text">Resume your payment</h2><p className="text-sm text-app-text-secondary">We will check Razorpay and reopen the same order if it is still unpaid. No new order or automatic charge is created.</p><TeacherButton loading={busy} onClick={()=>void resume()}>Check and resume checkout</TeacherButton>{message&&<p role="status" className="text-sm text-app-text-secondary">{message}</p>}</TeacherSurface>;
}
