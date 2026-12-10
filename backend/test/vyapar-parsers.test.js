const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseVyaparXml,
  deriveFinancialYear,
  parseTallyDate,
} = require('../services/vyapar/xmlParser');
const {
  parseCsv,
  buildCsvString,
  buildXlsxBuffer,
  readXlsxBuffer,
  parseVyaparTabularRows,
} = require('../services/vyapar/spreadsheetParser');

describe('Vyapar XML Parser (master.xml & voucher.xml)', () => {
  it('derives Indian Financial Year accurately across March/April boundary', () => {
    assert.equal(deriveFinancialYear(parseTallyDate('20260331')), 'FY2025-26');
    assert.equal(deriveFinancialYear(parseTallyDate('20260401')), 'FY2026-27');
    assert.equal(deriveFinancialYear(parseTallyDate('15-08-2026')), 'FY2026-27');
  });

  it('parses Tally-compatible master.xml StockItems and Ledgers with HSN, Barcode, and GSTIN', () => {
    const masterXml = `
      <ENVELOPE>
        <BODY><IMPORTDATA><REQUESTDATA>
          <TALLYMESSAGE>
            <STOCKITEM NAME="Wipro 9W LED Bulb">
              <PARTNO>WIP-LED-9W</PARTNO>
              <HSNCODE>85395000</HSNCODE>
              <BARCODE>8901234567890</BARCODE>
              <OPENINGBALANCE>120 Nos</OPENINGBALANCE>
              <OPENINGRATE>85.00/Nos</OPENINGRATE>
            </STOCKITEM>
          </TALLYMESSAGE>
          <TALLYMESSAGE>
            <LEDGER NAME="Sri Lakshmi Electricals">
              <PARENT>Sundry Debtors</PARENT>
              <PARTYGSTIN>33AABCU9603R1ZM</PARTYGSTIN>
              <LEDGERMOBILE>9840012345</LEDGERMOBILE>
            </LEDGER>
          </TALLYMESSAGE>
          <TALLYMESSAGE>
            <LEDGER NAME="Wipro Consumer Lighting">
              <PARENT>Sundry Creditors</PARENT>
              <PARTYGSTIN>29AAACW0387R1Z9</PARTYGSTIN>
            </LEDGER>
          </TALLYMESSAGE>
        </REQUESTDATA></IMPORTDATA></BODY>
      </ENVELOPE>
    `;

    const parsed = parseVyaparXml(masterXml);
    assert.equal(parsed.masters.skus.length, 1);
    assert.equal(parsed.masters.skus[0].vyaparKey, 'WIP-LED-9W');
    assert.equal(parsed.masters.skus[0].hsnCode, '85395000');
    assert.equal(parsed.masters.skus[0].barcode, '8901234567890');
    assert.equal(parsed.masters.parties.length, 1);
    assert.equal(parsed.masters.parties[0].gstin, '33AABCU9603R1ZM');
    assert.equal(parsed.masters.suppliers.length, 1);
    assert.equal(parsed.masters.suppliers[0].gstin, '29AAACW0387R1Z9');
  });

  it('parses Sales voucher.xml with exact Round_Off line and counter UPI payment', () => {
    const voucherXml = `
      <ENVELOPE>
        <BODY><IMPORTDATA><REQUESTDATA>
          <TALLYMESSAGE>
            <VOUCHER VCHTYPE="Sales">
              <VOUCHERNUMBER>INV-2026-101</VOUCHERNUMBER>
              <DATE>20260418</DATE>
              <PARTYLEDGERNAME>Sri Lakshmi Electricals</PARTYLEDGERNAME>
              <PARTYGSTIN>33AABCU9603R1ZM</PARTYGSTIN>
              <ALLINVENTORYENTRIES.LIST>
                <STOCKITEMNAME>Wipro 9W LED Bulb</STOCKITEMNAME>
                <ITEMCODE>WIP-LED-9W</ITEMCODE>
                <HSNCODE>85395000</HSNCODE>
                <ACTUALQTY>10 Nos</ACTUALQTY>
                <RATE>99.65/Nos</RATE>
                <AMOUNT>996.50</AMOUNT>
              </ALLINVENTORYENTRIES.LIST>
              <ALLLEDGERENTRIES.LIST>
                <LEDGERNAME>Sri Lakshmi Electricals</LEDGERNAME>
                <AMOUNT>-997.00</AMOUNT>
              </ALLLEDGERENTRIES.LIST>
              <ALLLEDGERENTRIES.LIST>
                <LEDGERNAME>Round Off</LEDGERNAME>
                <AMOUNT>0.50</AMOUNT>
              </ALLLEDGERENTRIES.LIST>
              <ALLLEDGERENTRIES.LIST>
                <LEDGERNAME>UPI GPay Counter</LEDGERNAME>
                <AMOUNT>500.00</AMOUNT>
              </ALLLEDGERENTRIES.LIST>
            </VOUCHER>
          </TALLYMESSAGE>
        </REQUESTDATA></IMPORTDATA></BODY>
      </ENVELOPE>
    `;

    const parsed = parseVyaparXml(voucherXml);
    assert.equal(parsed.vouchers.length, 1);
    const v = parsed.vouchers[0];
    assert.equal(v.voucherType, 'SALES');
    assert.equal(v.invoiceNo, 'INV-2026-101');
    assert.equal(v.financialYear, 'FY2026-27');
    assert.equal(v.grossAmount, 996.5);
    assert.equal(v.roundOffAmount, 0.5);
    assert.equal(v.netPayable, 997);
    assert.equal(v.paidAmount, 500);
    assert.equal(v.paymentMode, 'UPI');
    assert.equal(v.items.length, 1);
    assert.equal(v.items[0].quantity, 10);
  });
});

describe('Vyapar CSV & Native OOXML (.xlsx) Parser and Writer', () => {
  it('round-trips a multi-line Sales Excel (.xlsx) export with exact Round_Off grouping', () => {
    const headers = [
      'Date',
      'Invoice No',
      'Transaction Type',
      'Party Name',
      'Party GSTIN',
      'Item Name',
      'Item Code',
      'HSN Code',
      'Quantity',
      'Unit Price',
      'Item Amount',
      'Round Off',
      'Total Amount',
      'Received',
      'Payment Type',
    ];
    const rows = [
      ['18-04-2026', 'VY-501', 'Sale', 'Alpha Traders', '33AAAFA1111A1Z1', 'LED 9W', 'SKU-9W', '8539', 5, 100.12, 500.6, -0.2, 800, 300, 'Cash'],
      ['18-04-2026', 'VY-501', 'Sale', 'Alpha Traders', '33AAAFA1111A1Z1', 'Switch 6A', 'SKU-6A', '8536', 6, 49.93, 299.6, -0.2, 800, 300, 'Cash'],
    ];

    const xlsxBuf = buildXlsxBuffer('Sales_Report', headers, rows);
    const readBackRows = readXlsxBuffer(xlsxBuf);
    assert.equal(readBackRows.length, 3);

    const parsed = parseVyaparTabularRows(readBackRows, 'Sales_April.xlsx');
    assert.equal(parsed.vouchers.length, 1);
    const v = parsed.vouchers[0];
    assert.equal(v.invoiceNo, 'VY-501');
    assert.equal(v.items.length, 2);
    assert.equal(v.grossAmount, 800.2);
    assert.equal(v.roundOffAmount, -0.2);
    assert.equal(v.netPayable, 800);
    assert.equal(v.paidAmount, 300);
  });

  it('neutralizes spreadsheet formula injection in CSV export and parses Stock Summary CSV', () => {
    const csv = buildCsvString(['Item Name', 'Item Code', 'Closing Stock', 'Purchase Price'], [
      ['=HYPERLINK("bad")', 'SKU-SAFE', 42, 120],
    ]);
    assert.match(csv, /'=HYPERLINK/);

    const stockCsv = [
      'Item Name,Item Code,HSN Code,Closing Stock,Purchase Price',
      'LED Panel 15W,PNL-15W,85395000,75,240',
    ].join('\n');
    const parsed = parseVyaparTabularRows(parseCsv(stockCsv), 'Stock_Summary.csv');
    assert.equal(parsed.vouchers.length, 1);
    assert.equal(parsed.vouchers[0].voucherType, 'STOCK_ADJUSTMENT');
    assert.equal(parsed.vouchers[0].items[0].targetStockCount, 75);
    assert.equal(parsed.vouchers[0].items[0].isAbsoluteTarget, true);
  });
});
