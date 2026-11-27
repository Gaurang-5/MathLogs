import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
let container:HTMLDivElement;let root:Root;
import { RecoveryCheckout } from './RecoveryCheckout';
import { api } from '../../utils/api';
vi.mock('../../utils/api',()=>({api:{post:vi.fn()}}));
vi.mock('./recoverySignals',()=>({reportCheckoutRecoverySignal:vi.fn()}));
let opened:Record<string,unknown>|null;
beforeEach(()=>{container=document.createElement('div');document.body.appendChild(container);root=createRoot(container);vi.clearAllMocks();opened=null;window.history.replaceState({},'', '/billing?recovery=case-1');Object.defineProperty(window,'Razorpay',{configurable:true,value:class{options:Record<string,unknown>;constructor(options:Record<string,unknown>){this.options=options}on(){}open(){opened=this.options}}})});
afterEach(()=>{act(()=>root.unmount());container.remove();window.history.replaceState({},'','/');delete window.Razorpay});
it('reopens the bound original order without creating a new payment',async()=>{
 vi.mocked(api.post).mockResolvedValue({success:true,mode:'ORDER',keyId:'rzp_test_example',orderId:'order_original',amount:200000,currency:'INR'});
 await act(async()=>root.render(<RecoveryCheckout loadProvider={async()=>true} onPaid={async()=>{}}/>));
 await act(async()=>{container.querySelector('button')!.click();});
 expect(opened).toMatchObject({order_id:'order_original',amount:200000,currency:'INR'});
 expect(api.post).toHaveBeenCalledWith('/integrations/recovery/cases/case-1/checkout',{});expect(api.post).toHaveBeenCalledTimes(1);
});
it('does not open checkout when verification blocks a paid case',async()=>{
 vi.mocked(api.post).mockRejectedValue(new Error('Payment is already resolved'));
 await act(async()=>root.render(<RecoveryCheckout loadProvider={async()=>true} onPaid={async()=>{}}/>));
 await act(async()=>{container.querySelector('button')!.click();});
 expect(container.textContent).toContain('Payment is already resolved');expect(opened).toBeNull();
});
