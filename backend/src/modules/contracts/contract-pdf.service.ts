import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { formatInrFromPaise } from './contract-math.js';

function renderPdf(draw: (doc: InstanceType<typeof PDFDocument>) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    draw(doc);
    doc.end();
  });
}

function header(doc: InstanceType<typeof PDFDocument>, title: string, number: string, sellerName = 'MyClinic / DocDin Platform') {
  doc.fontSize(20).fillColor('#0B2538').text(sellerName, { continued: false });
  doc.fontSize(13).fillColor('#0F5C6E').text(title);
  doc.moveDown(0.3);
  doc.fontSize(10).fillColor('#465D6A').text(`Reference: ${number}`);
  doc.moveTo(48, doc.y + 8).lineTo(547, doc.y + 8).strokeColor('#DCE3E0').stroke();
  doc.moveDown(1.2);
}

@Injectable()
export class ContractPdfService {
  contractPdf(data: {
    contractNumber: string;
    status: string;
    sellerName: string;
    clinicLegalName: string;
    clinicAddress: string;
    clinicGstin: string | null;
    authorizedRepresentative: string;
    contactEmail: string;
    contactPhone: string;
    startDate: string;
    endDate: string;
    durationMonths: number;
    paymentTerms: string | null;
    items: { description: string; quantity: number; unitPricePaise: bigint; totalPaise: bigint }[];
    subtotalPaise: bigint;
    discountPaise: bigint;
    taxablePaise: bigint;
    taxRateBps: number;
    cgstPaise: bigint;
    sgstPaise: bigint;
    igstPaise: bigint;
    taxAmountPaise: bigint;
    finalPayablePaise: bigint;
  }): Promise<Buffer> {
    return renderPdf((doc) => {
      header(doc, 'Annual Service Contract', data.contractNumber, data.sellerName);
      doc.fontSize(10).fillColor('#122634');
      doc.text(`Status: ${data.status}`);
      doc.text(`Service Period: ${data.startDate} to ${data.endDate} (${data.durationMonths} months)`);
      doc.moveDown(0.8);
      doc.font('Helvetica-Bold').text('Clinic Details');
      doc.font('Helvetica').text(data.clinicLegalName);
      doc.text(data.clinicAddress);
      if (data.clinicGstin) doc.text(`GSTIN: ${data.clinicGstin}`);
      doc.text(`Authorized Representative: ${data.authorizedRepresentative}`);
      doc.text(`Contact: ${data.contactEmail} | ${data.contactPhone}`);
      doc.moveDown(1);
      doc.font('Helvetica-Bold').text('Service Line Items');
      doc.moveDown(0.3);
      doc.font('Helvetica');
      for (const item of data.items) {
        doc.text(`${item.description}  (Qty ${item.quantity} x ${formatInrFromPaise(item.unitPricePaise)})  —  ${formatInrFromPaise(item.totalPaise)}`);
      }
      doc.moveDown(0.8);
      doc.text(`Subtotal: ${formatInrFromPaise(data.subtotalPaise)}`);
      doc.text(`Discount: -${formatInrFromPaise(data.discountPaise)}`);
      doc.text(`Taxable Value: ${formatInrFromPaise(data.taxablePaise)}`);
      if (data.cgstPaise > 0n || data.sgstPaise > 0n) {
        doc.text(`CGST: ${formatInrFromPaise(data.cgstPaise)}  |  SGST: ${formatInrFromPaise(data.sgstPaise)}`);
      }
      if (data.igstPaise > 0n) {
        doc.text(`IGST: ${formatInrFromPaise(data.igstPaise)}`);
      }
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#0B2538').text(`Final Payable: ${formatInrFromPaise(data.finalPayablePaise)}`);
      doc.moveDown(1);
      if (data.paymentTerms) {
        doc.font('Helvetica-Bold').fontSize(10).text('Payment Terms');
        doc.font('Helvetica').text(data.paymentTerms);
      }
      doc.moveDown(1.5);
      doc.fontSize(8).fillColor('#465D6A').text(
        'Note: Annual contract-based service only. No recurring auto-debit or automatic renewal. Tax figures must be reviewed by a qualified Chartered Accountant prior to production tax filing.',
      );
    });
  }

  quotationPdf(data: {
    quotationNumber: string;
    sellerName: string;
    clinicLegalName: string;
    durationMonths: number;
    validUntil: string;
    status: string;
    terms: string | null;
    items: { description: string; quantity: number; unitPricePaise: bigint; totalPaise: bigint }[];
    discountPaise: bigint;
    taxablePaise: bigint;
    taxAmountPaise: bigint;
    totalPaise: bigint;
  }): Promise<Buffer> {
    return renderPdf((doc) => {
      header(doc, 'Annual Service Quotation', data.quotationNumber, data.sellerName);
      doc.fontSize(10).fillColor('#122634');
      doc.text(`Prepared for: ${data.clinicLegalName}`);
      doc.text(`Duration: ${data.durationMonths} months | Valid until: ${data.validUntil} | Status: ${data.status}`);
      doc.moveDown(0.8);
      doc.font('Helvetica-Bold').text('Proposed Items');
      doc.font('Helvetica').moveDown(0.3);
      for (const item of data.items) {
        doc.text(`${item.description}  (Qty ${item.quantity} x ${formatInrFromPaise(item.unitPricePaise)})  —  ${formatInrFromPaise(item.totalPaise)}`);
      }
      doc.moveDown(0.8);
      doc.text(`Discount: -${formatInrFromPaise(data.discountPaise)}`);
      doc.text(`Taxable Value: ${formatInrFromPaise(data.taxablePaise)}`);
      doc.text(`Tax: ${formatInrFromPaise(data.taxAmountPaise)}`);
      doc.font('Helvetica-Bold').fontSize(12).text(`Total Quoted Amount: ${formatInrFromPaise(data.totalPaise)}`);
      if (data.terms) {
        doc.moveDown(1).font('Helvetica-Bold').fontSize(10).text('Terms');
        doc.font('Helvetica').text(data.terms);
      }
      doc.moveDown(1.5).fontSize(8).fillColor('#465D6A').text(
        'This quotation does not activate a service contract or license. Acceptance, payment verification, and manual Super Admin approval are required.',
      );
    });
  }

  invoicePdf(data: {
    invoiceNumber: string;
    invoiceDate: string;
    kind: string;
    status: string;
    sellerName: string;
    sellerGstin: string | null;
    sellerStateCode: string;
    clinicLegalName: string;
    billingAddress: string;
    gstin: string | null;
    placeOfSupplyStateCode: string;
    servicePeriodStart: string;
    servicePeriodEnd: string;
    items: { description: string; hsnSacCode: string | null; quantity: number; unitPricePaise: bigint; totalPaise: bigint }[];
    subtotalPaise: bigint;
    discountPaise: bigint;
    taxablePaise: bigint;
    taxRateBps: number;
    cgstPaise: bigint;
    sgstPaise: bigint;
    igstPaise: bigint;
    taxAmountPaise: bigint;
    totalPayablePaise: bigint;
    amountPaidPaise: bigint;
    outstandingPaise: bigint;
  }): Promise<Buffer> {
    return renderPdf((doc) => {
      header(doc, `Tax Invoice (${data.kind.replaceAll('_', ' ')})`, data.invoiceNumber, data.sellerName);
      doc.fontSize(10).fillColor('#122634');
      doc.text(`Invoice Date: ${data.invoiceDate} | Status: ${data.status}`);
      doc.text(`Service Period: ${data.servicePeriodStart} to ${data.servicePeriodEnd}`);
      if (data.sellerGstin) doc.text(`Supplier GSTIN: ${data.sellerGstin} (State Code ${data.sellerStateCode})`);
      doc.moveDown(0.7);
      doc.font('Helvetica-Bold').text('Bill To');
      doc.font('Helvetica').text(data.clinicLegalName);
      doc.text(data.billingAddress);
      if (data.gstin) doc.text(`GSTIN: ${data.gstin}`);
      doc.text(`Place of Supply State Code: ${data.placeOfSupplyStateCode}`);
      doc.moveDown(0.9);
      doc.font('Helvetica-Bold').text('Items');
      doc.font('Helvetica').moveDown(0.3);
      for (const item of data.items) {
        const sac = item.hsnSacCode ? ` [SAC/HSN ${item.hsnSacCode}]` : '';
        doc.text(`${item.description}${sac} — Qty ${item.quantity} x ${formatInrFromPaise(item.unitPricePaise)} = ${formatInrFromPaise(item.totalPaise)}`);
      }
      doc.moveDown(0.8);
      doc.text(`Subtotal: ${formatInrFromPaise(data.subtotalPaise)}`);
      doc.text(`Discount: -${formatInrFromPaise(data.discountPaise)}`);
      doc.text(`Taxable Value: ${formatInrFromPaise(data.taxablePaise)} (GST ${(data.taxRateBps / 100).toFixed(2)}%)`);
      if (data.cgstPaise > 0n || data.sgstPaise > 0n) {
        doc.text(`CGST: ${formatInrFromPaise(data.cgstPaise)}  |  SGST: ${formatInrFromPaise(data.sgstPaise)}`);
      }
      if (data.igstPaise > 0n) {
        doc.text(`IGST: ${formatInrFromPaise(data.igstPaise)}`);
      }
      doc.font('Helvetica-Bold').fontSize(12).fillColor('#0B2538').text(`Total Payable: ${formatInrFromPaise(data.totalPayablePaise)}`);
      doc.font('Helvetica').fontSize(10).text(`Amount Paid: ${formatInrFromPaise(data.amountPaidPaise)}  |  Outstanding: ${formatInrFromPaise(data.outstandingPaise)}`);
      doc.moveDown(1.5).fontSize(8).fillColor('#465D6A').text(
        'Issued invoices are immutable. Tax configuration and GST presentation must be reviewed by a qualified CA before statutory filing.',
      );
    });
  }

  receiptPdf(data: {
    receiptNumber: string;
    sellerName: string;
    clinicLegalName: string;
    contractNumber: string;
    paymentDate: string;
    paymentMethod: string;
    transactionReference: string | null;
    amountReceivedPaise: bigint;
    remainingBalancePaise: bigint;
    receivedBy: string | null;
  }): Promise<Buffer> {
    return renderPdf((doc) => {
      header(doc, 'Verified Payment Receipt', data.receiptNumber, data.sellerName);
      doc.fontSize(11).fillColor('#122634');
      doc.text(`Received from: ${data.clinicLegalName}`);
      doc.text(`Contract Reference: ${data.contractNumber}`);
      doc.text(`Payment Date: ${data.paymentDate}`);
      doc.text(`Method: ${data.paymentMethod.replaceAll('_', ' ')}`);
      if (data.transactionReference) doc.text(`Transaction Ref: ${data.transactionReference}`);
      if (data.receivedBy) doc.text(`Verified By: ${data.receivedBy}`);
      doc.moveDown(1);
      doc.font('Helvetica-Bold').fontSize(14).fillColor('#0F5C6E').text(`Amount Received: ${formatInrFromPaise(data.amountReceivedPaise)}`);
      doc.font('Helvetica').fontSize(11).fillColor('#122634').text(`Remaining Contract Balance: ${formatInrFromPaise(data.remainingBalancePaise)}`);
      doc.moveDown(1.5).fontSize(8).fillColor('#465D6A').text(
        'Issued strictly after payment verification. Payment receipt does not by itself activate or renew a contract without authorized approval.',
      );
    });
  }

  creditNotePdf(data: {
    creditNoteNumber: string;
    sellerName: string;
    clinicLegalName: string;
    contractNumber: string;
    issuedAt: string;
    amountPaise: bigint;
    taxAmountPaise: bigint;
    reason: string;
  }): Promise<Buffer> {
    return renderPdf((doc) => {
      header(doc, 'Credit Note', data.creditNoteNumber, data.sellerName);
      doc.fontSize(10).fillColor('#122634');
      doc.text(`Issued To: ${data.clinicLegalName}`);
      doc.text(`Contract Reference: ${data.contractNumber}`);
      doc.text(`Date: ${data.issuedAt}`);
      doc.moveDown(0.8);
      doc.font('Helvetica-Bold').fontSize(12).text(`Credit Amount: ${formatInrFromPaise(data.amountPaise)}`);
      doc.font('Helvetica').fontSize(10).text(`Included Tax Adjustment: ${formatInrFromPaise(data.taxAmountPaise)}`);
      doc.moveDown(0.5).text(`Reason: ${data.reason}`);
    });
  }
}
