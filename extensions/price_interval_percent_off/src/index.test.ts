import { describe, expect, test } from 'vitest';
import type { Billing, Commerce, Context } from '@stripe/extensibility-sdk';
import { Decimal } from '@stripe/extensibility-sdk';

import PriceIntervalPercentOff, {
  type PriceInterval,
  type PriceIntervalPercentOffConfig,
} from './index.js';

type RecurringPrice = Commerce.DiscountCalculation.RecurringPrice;

const context: Context = { type: 'script', id: 'test', livemode: false };
const period = { value: 'oneTime' as const, at: new Date('2026-01-01T00:00:00Z') };

const every = (intervalCount: number, interval: PriceInterval): RecurringPrice => ({
  interval,
  intervalCount,
});
const monthly = every(1, 'month');
const annual = every(1, 'year');
const quarterly = every(3, 'month');

function line(
  subtotal: number,
  recurring: RecurringPrice | undefined,
  currency: Billing.Currency = 'usd'
): Commerce.DiscountCalculation.DiscountableLineItem {
  return {
    subtotal: { amount: Decimal.from(subtotal), currency },
    quantity: Decimal.from(1),
    period,
    price: {
      id: `price_${subtotal}`,
      metadata: {},
      tiers: [],
      ...(recurring
        ? { type: 'recurring' as const, recurring }
        : { type: 'one_time' as const }),
    },
  };
}

const config: PriceIntervalPercentOffConfig = {
  percentageOff: 0.25,
  interval: 'month',
  intervalCount: 1,
};

function calculate(
  lineItems: Commerce.DiscountCalculation.DiscountableLineItem[],
  override: Partial<PriceIntervalPercentOffConfig> = {},
  grossAmount = 100_000
) {
  return new PriceIntervalPercentOff().computeDiscounts(
    {
      grossAmount: { amount: Decimal.from(grossAmount), currency: 'usd' },
      lineItems,
      subscriptions: {},
    },
    { ...config, ...override },
    context
  ).discount.amount;
}

describe('PriceIntervalPercentOff', () => {
  test('sums percentage discounts for every price on the configured interval', () => {
    const discount = calculate([line(4_000, monthly), line(6_000, monthly)]);

    expect(discount.amount.toString()).toBe('2500');
  });

  test('ignores prices on other intervals and one-time prices', () => {
    const discount = calculate([
      line(2_000, monthly),
      line(20_000, annual),
      line(6_000, quarterly),
      line(5_000, undefined),
    ]);

    expect(discount.amount.toString()).toBe('500');
  });

  test.each<[PriceInterval, number]>([
    ['day', 1],
    ['day', 30],
    ['week', 2],
    ['month', 3],
    ['month', 6],
    ['year', 1],
  ])('discounts only prices billed every %s × %i', (interval, intervalCount) => {
    const discount = calculate(
      [
        line(4_000, every(intervalCount, interval)),
        line(8_000, every(intervalCount + 1, interval)),
        line(16_000, monthly.interval === interval ? annual : monthly),
      ],
      { interval, intervalCount }
    );

    expect(discount.amount.toString()).toBe('1000');
  });

  test.each<[RecurringPrice, PriceInterval, number]>([
    [every(4, 'week'), 'month', 1],
    [every(30, 'day'), 'month', 1],
    [every(12, 'month'), 'year', 1],
    [every(1, 'year'), 'month', 12],
    [every(7, 'day'), 'week', 1],
  ])(
    'treats equivalent-looking period %o as different from %s × %i',
    (recurring, interval, intervalCount) => {
      const discount = calculate([line(4_000, recurring)], { interval, intervalCount });

      expect(discount.amount.toString()).toBe('0');
    }
  );

  test.each<[PriceInterval, number]>([
    ['day', 1],
    ['day', 1095],
    ['week', 156],
    ['month', 36],
    ['year', 3],
  ])(
    'accepts the supported billing period boundary %s × %i',
    (interval, intervalCount) => {
      const discount = calculate([line(4_000, every(intervalCount, interval))], {
        interval,
        intervalCount,
      });

      expect(discount.amount.toString()).toBe('1000');
    }
  );

  test.each<[PriceInterval, number]>([
    ['day', 0],
    ['day', 1096],
    ['week', 157],
    ['month', 37],
    ['year', 4],
    ['month', -1],
    ['month', 1.5],
  ])('returns zero for unsupported billing period %s × %s', (interval, intervalCount) => {
    const discount = calculate([line(4_000, every(intervalCount, interval))], {
      interval,
      intervalCount,
    });

    expect(discount.amount.toString()).toBe('0');
  });

  test('returns zero for an unknown interval', () => {
    const discount = calculate([line(4_000, monthly)], {
      interval: 'hour' as PriceInterval,
    });

    expect(discount.amount.toString()).toBe('0');
  });

  test('includes usage-based prices on the configured interval', () => {
    const discount = calculate([
      line(4_000, { ...monthly, usageType: 'metered', meter: 'mtr_123' }),
      line(4_000, { ...monthly, usageType: 'licensed' }),
    ]);

    expect(discount.amount.toString()).toBe('2000');
  });

  test('ignores missing prices and line items in another currency', () => {
    const withoutPrice: Commerce.DiscountCalculation.DiscountableLineItem = {
      subtotal: { amount: Decimal.from(4_000), currency: 'usd' },
      quantity: Decimal.from(1),
      period,
    };
    const discount = calculate([withoutPrice, line(4_000, monthly, 'eur')]);

    expect(discount.amount.toString()).toBe('0');
  });

  test('discounts positive proration lines and ignores proration credits', () => {
    const discount = calculate([line(-4_000, monthly), line(2_000, monthly)]);

    expect(discount.amount.toString()).toBe('500');
  });

  test('ignores a matching line with a zero subtotal', () => {
    const discount = calculate([line(0, monthly), line(4_000, monthly)]);

    expect(discount.amount.toString()).toBe('1000');
  });

  test('does not round fractional discounts', () => {
    const discount = calculate([line(333, monthly)]);

    expect(discount.amount.toString()).toBe('83.25');
  });

  test('applies the maximum valid percentage of 1 before summing line discounts', () => {
    const discount = calculate([line(8_000, monthly), line(8_000, monthly)], {
      percentageOff: 1,
    });

    expect(discount.amount.toString()).toBe('16000');
  });

  test('caps the aggregate discount at the invoice total', () => {
    const discount = calculate(
      [line(8_000, monthly), line(8_000, monthly)],
      { percentageOff: 1 },
      10_000
    );

    expect(discount.amount.toString()).toBe('10000');
  });

  test('returns zero for no matching lines or zero percent', () => {
    expect(calculate([line(4_000, annual)]).amount.toString()).toBe('0');
    expect(
      calculate([line(4_000, monthly)], { percentageOff: 0 }).amount.toString()
    ).toBe('0');
  });

  test('returns zero for a negative percentage', () => {
    const discount = calculate([line(4_000, monthly)], { percentageOff: -0.25 });

    expect(discount.amount.toString()).toBe('0');
  });

  test('matches line-item and invoice currencies case-insensitively', () => {
    const discount = calculate([line(4_000, monthly, 'USD' as Billing.Currency)]);

    expect(discount.amount.toString()).toBe('1000');
    expect(discount.currency).toBe('usd');
  });

  test.each([0, -1_000])('returns zero for a gross amount of %s', (grossAmount) => {
    const discount = calculate([line(4_000, monthly)], {}, grossAmount);

    expect(discount.amount.toString()).toBe('0');
  });

  test('returns zero in the invoice currency when there are no line items', () => {
    const discount = calculate([]);

    expect(discount.amount.toString()).toBe('0');
    expect(discount.currency).toBe('usd');
  });
});
