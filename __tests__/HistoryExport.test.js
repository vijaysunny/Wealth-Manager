// Phase 15 C3: exports never contain the SMS text kept with captures.
import { exportHistory } from '../utils/HistoryExport';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
const mockWritten = [];
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  EncodingType: { Base64: 'base64' },
  writeAsStringAsync: jest.fn(async (uri, text) => {
    mockWritten.push(text);
  }),
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: async () => true,
  shareAsync: jest.fn(async () => {}),
}));

const rows = [
  {
    id: 1,
    fullDate: '2026-11-27T10:00:00.000Z',
    title: 'Zepto',
    type: 'expense',
    amount: 349,
    category: 'Groceries',
    account: 'Axis Bank',
    sms: { sender: 'AX-AXISBK', body: 'SECRET-SMS-BODY Rs 349 debited' },
  },
];

beforeEach(() => (mockWritten.length = 0));

test('CSV has no SMS text or sender', async () => {
  await exportHistory(rows, 'csv');
  expect(mockWritten[0]).toMatch(/Zepto/);
  expect(mockWritten[0]).not.toMatch(/SECRET-SMS-BODY|AX-AXISBK/);
});

test('XLSX has no SMS text or sender', async () => {
  await exportHistory(rows, 'xlsx');
  const XLSX = require('xlsx');
  const wb = XLSX.read(mockWritten[0], { type: 'base64' });
  const csv = XLSX.utils.sheet_to_csv(wb.Sheets.Transactions);
  expect(csv).toMatch(/Zepto/);
  expect(csv).not.toMatch(/SECRET-SMS-BODY|AX-AXISBK/);
});
