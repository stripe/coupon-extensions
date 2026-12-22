/**
 * Price Interval Percent Off Extension
 *
 * This Stripe Coupon extension applies a percentage discount only to invoice
 * line items whose prices recur on a configured billing interval, such as
 * every month, every 3 months, or every year.
 *
 * Key Features:
 * - Targets prices whose interval and interval count both match the
 *   configuration exactly, including usage-based prices
 * - Treats equivalent-looking periods as different (for example, 1 month does
 *   not match 4 weeks or 30 days, and 12 months does not match 1 year)
 * - Ignores one-time prices and line items without a price
 * - Applies the percentage to each eligible line item's subtotal
 * - Adds all eligible line discounts into one invoice-level discount
 * - Never discounts more than the invoice total or returns a negative amount
 * - Returns no discount for a billing period outside Stripe's supported range
 *   of 1 day to 3 years
 *
 * Use Cases:
 * - Run a monthly-plan promotion on a product that also has an annual price
 * - Discount only annual or quarterly plans without tagging prices with metadata
 */

import type { Commerce, Context } from '@stripe/extensibility-sdk';
import { Decimal } from '@stripe/extensibility-sdk';

export type PriceInterval = 'day' | 'week' | 'month' | 'year';

/**
 * Largest interval count Stripe allows for an interval, keeping the billing
 * period at or under 3 years. Returns 0 for an unknown interval.
 */
function maximumIntervalCount(interval: string): number {
  switch (interval) {
    case 'day':
      return 1095;
    case 'week':
      return 156;
    case 'month':
      return 36;
    case 'year':
      return 3;
    default:
      return 0;
  }
}

export interface PriceIntervalPercentOffConfig extends Record<string, unknown> {
  /**
   * Percentage to discount from each line item whose price bills on the configured interval.
   * @displayName Percentage off
   * @format percent
   * @maximum 1
   * @minimum 0
   */
  percentageOff: number;

  /**
   * Unit of the billing period that a price must recur on to be discounted.
   * @displayName Interval
   * @displayName :day Day
   * @displayName :week Week
   * @displayName :month Month
   * @displayName :year Year
   */
  interval: PriceInterval;

  /**
   * Number of intervals in the billing period, such as 3 with Month for quarterly prices. The billing period must be between 1 day and 3 years: at most 1095 days, 156 weeks, 36 months, or 3 years.
   * @displayName Interval count
   * @multipleOf 1
   * @minimum 1
   * @maximum 1095
   */
  intervalCount: number;
}

function minimum(left: Decimal, right: Decimal): Decimal {
  return left.lte(right) ? left : right;
}

function isSupportedBillingPeriod(config: PriceIntervalPercentOffConfig): boolean {
  return (
    Number.isInteger(config.intervalCount) &&
    config.intervalCount >= 1 &&
    config.intervalCount <= maximumIntervalCount(config.interval)
  );
}

function billsOnInterval(
  lineItem: Commerce.DiscountCalculation.DiscountableLineItem,
  config: PriceIntervalPercentOffConfig
): boolean {
  const recurring = lineItem.price?.recurring;
  return (
    recurring?.interval === config.interval &&
    recurring.intervalCount === config.intervalCount
  );
}

export default class PriceIntervalPercentOff implements Commerce.DiscountCalculation<PriceIntervalPercentOffConfig> {
  computeDiscounts(
    request: Commerce.DiscountCalculation.DiscountableItem,
    config: PriceIntervalPercentOffConfig,
    _context: Context
  ): Commerce.DiscountCalculation.DiscountResult {
    const { grossAmount } = request;
    const percentage = Math.min(Math.max(config.percentageOff, 0), 1);

    let totalDiscount = Decimal.zero;
    if (percentage > 0 && isSupportedBillingPeriod(config)) {
      for (const lineItem of request.lineItems) {
        const currencyMatches =
          lineItem.subtotal.currency.toLowerCase() === grossAmount.currency.toLowerCase();

        if (
          billsOnInterval(lineItem, config) &&
          currencyMatches &&
          lineItem.subtotal.amount.isPositive()
        ) {
          totalDiscount = totalDiscount.add(lineItem.subtotal.amount.mul(percentage));
        }
      }
    }

    const cappedDiscount = grossAmount.amount.isPositive()
      ? minimum(totalDiscount, grossAmount.amount)
      : Decimal.zero;

    return {
      discount: {
        amount: {
          amount: cappedDiscount.isNegative() ? Decimal.zero : cappedDiscount,
          currency: grossAmount.currency,
        },
      },
    };
  }
}
