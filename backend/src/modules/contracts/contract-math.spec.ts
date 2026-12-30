import { describe, expect, it } from 'vitest';
import {
  CONTRACT_TRANSITIONS,
  LICENSE_TRANSITIONS,
  PAYMENT_TRANSITIONS,
  calculateContractBalance,
  calculateGstPaise,
  computeEndDateIso,
  formatDocNumber,
  formatInrFromPaise,
  sumLineItemsPaise,
} from './contract-math.js';

describe('contract-math (exact integer paise)', () => {
  it('sums line items without floating point drift', () => {
    expect(sumLineItemsPaise([
      { quantity: 1, unitPricePaise: 2500000n },
      { quantity: 2, unitPricePaise: 250000n },
    ])).toBe(3000000n);
    expect(() => sumLineItemsPaise([{ quantity: 0, unitPricePaise: 100n }])).toThrow();
  });

  it('splits intra-state GST into CGST+SGST and inter-state into IGST', () => {
    const intra = calculateGstPaise({
      subtotalPaise: 3000000n,
      discountPaise: 0n,
      gstEnabled: true,
      rateBps: 1800,
      sellerStateCode: '27',
      placeOfSupplyStateCode: '27',
    });
    expect(intra.taxAmountPaise).toBe(540000n);
    expect(intra.cgstPaise).toBe(270000n);
    expect(intra.sgstPaise).toBe(270000n);
    expect(intra.igstPaise).toBe(0n);
    expect(intra.finalPayablePaise).toBe(3540000n);

    const inter = calculateGstPaise({
      subtotalPaise: 3000000n,
      discountPaise: 500000n,
      gstEnabled: true,
      rateBps: 1800,
      sellerStateCode: '27',
      placeOfSupplyStateCode: '09',
    });
    expect(inter.taxablePaise).toBe(2500000n);
    expect(inter.igstPaise).toBe(450000n);
    expect(inter.cgstPaise).toBe(0n);
    expect(inter.finalPayablePaise).toBe(2950000n);

    // Odd paise split keeps CGST + SGST === taxAmountPaise exactly
    const odd = calculateGstPaise({
      subtotalPaise: 101n,
      discountPaise: 0n,
      gstEnabled: true,
      rateBps: 1800,
      sellerStateCode: '27',
      placeOfSupplyStateCode: '27',
    });
    expect(odd.cgstPaise + odd.sgstPaise).toBe(odd.taxAmountPaise);
  });

  it('tracks partial installments, refunds, credit notes, and overpayment accurately', () => {
    // ₹30,000 contract: 3 installments of ₹10,000
    expect(calculateContractBalance({
      finalPayablePaise: 3000000n, verifiedPaidPaise: 1000000n, refundedPaise: 0n, creditNotesPaise: 0n,
    })).toMatchObject({ outstandingPaise: 2000000n, paymentStatus: 'PARTIALLY_PAID' });

    expect(calculateContractBalance({
      finalPayablePaise: 3000000n, verifiedPaidPaise: 3000000n, refundedPaise: 0n, creditNotesPaise: 0n,
    })).toMatchObject({ outstandingPaise: 0n, paymentStatus: 'PAID' });

    expect(calculateContractBalance({
      finalPayablePaise: 3000000n, verifiedPaidPaise: 3200000n, refundedPaise: 0n, creditNotesPaise: 0n,
    })).toMatchObject({ overpaymentPaise: 200000n, paymentStatus: 'OVERPAID' });

    expect(calculateContractBalance({
      finalPayablePaise: 3000000n, verifiedPaidPaise: 3000000n, refundedPaise: 500000n, creditNotesPaise: 500000n,
    })).toMatchObject({ netPayablePaise: 2500000n, netCollectedPaise: 2500000n, outstandingPaise: 0n, paymentStatus: 'PAID' });
  });

  it('computes inclusive annual calendar dates and human-readable numbers', () => {
    expect(computeEndDateIso('2027-01-01', 12)).toBe('2027-12-31');
    expect(computeEndDateIso('2028-01-01', 12)).toBe('2028-12-31');
    expect(formatDocNumber('MC-CON', 2027, 1)).toBe('MC-CON-2027-000001');
    expect(formatInrFromPaise(3000000n)).toBe('₹30,000');
    expect(formatInrFromPaise(3000050n)).toBe('₹30,000.50');
  });

  it('forbids invalid state jumps across contracts, licenses, and payments', () => {
    expect(CONTRACT_TRANSITIONS.DRAFT).not.toContain('ACTIVE');
    expect(CONTRACT_TRANSITIONS.TERMINATED).toEqual([]);
    expect(LICENSE_TRANSITIONS.REVOKED).toEqual([]);
    expect(LICENSE_TRANSITIONS.SUSPENDED).toContain('ACTIVE');
    expect(PAYMENT_TRANSITIONS.PENDING_VERIFICATION).toContain('VERIFIED');
    expect(PAYMENT_TRANSITIONS.REJECTED).toEqual([]);
  });
});
