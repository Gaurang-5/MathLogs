import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectRecoveryPayment } from '../src/services/recoveryPaymentState';

const expected = { providerOrderId: 'order_1', amountPaise: 200000 };
const order = { id: 'order_1', amount: 200000, amount_paid: 0, currency: 'INR', status: 'attempted' };
const payment = { id: 'pay_1', order_id: 'order_1', amount: 200000, currency: 'INR', status: 'captured', created_at: 1788600000 };
test('requires a bound captured payment before counting recovered money', () => {
  assert.equal(inspectRecoveryPayment(expected, { ...order, status: 'paid', amount_paid: 200000 }, []).status, 'pending');
  assert.equal(inspectRecoveryPayment(expected, order, [payment]).capturedPaise, 200000);
});
test('rejects wrong order, currency and zero-value obligations', () => {
  assert.throws(() => inspectRecoveryPayment(expected, { ...order, currency: 'USD' }, []), /binding/i);
  assert.throws(() => inspectRecoveryPayment(expected, order, [{ ...payment, order_id: 'another' }]), /binding/i);
  assert.throws(() => inspectRecoveryPayment({ ...expected, amountPaise: 0 }, { ...order, amount: 0 }, []), /binding/i);
});
test('holds authorization and partial captures; deduplicates provider payments', () => {
  assert.equal(inspectRecoveryPayment(expected, order, [{ ...payment, status: 'authorized' }]).status, 'authorized');
  assert.equal(inspectRecoveryPayment(expected, order, [{ ...payment, amount: 100000 }]).status, 'partially_paid');
  assert.equal(inspectRecoveryPayment(expected, order, [payment, payment]).capturedPaise, 200000);
});
