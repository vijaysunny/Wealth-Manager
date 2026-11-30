import { smsOf, SMS_MAX } from '../utils/SmsText';
test('smsOf trims and caps, null without text', () => {
  expect(smsOf(' AX-AXISBK ', ' hi ')).toEqual({ sender: 'AX-AXISBK', body: 'hi' });
  expect(smsOf(null, 'a'.repeat(SMS_MAX + 5)).body).toHaveLength(SMS_MAX);
  expect(smsOf(undefined, 'a').sender).toBe('');
  expect(smsOf('x', '  ')).toBeNull();
  expect(smsOf('x', null)).toBeNull();
});
