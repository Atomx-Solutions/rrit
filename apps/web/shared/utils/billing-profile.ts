import { z } from 'zod'
import { isCountryCode } from './countries'

const text = (min: number, max: number) => z.string().trim().min(min).max(max)

/**
 * Who pays: a private person, or a business with the details its invoice must
 * carry. Shared by the billing form and the server, so both accept the same.
 */
export const billingProfileSchema = z.discriminatedUnion('isBusiness', [
  z.object({ isBusiness: z.literal(false) }).strict(),
  z.object({
    isBusiness: z.literal(true),
    legalName: text(2, 200),
    addressLine: text(2, 300),
    postalCode: text(2, 20),
    city: text(2, 120),
    countryCode: z.string().trim().toUpperCase().refine((value): boolean => isCountryCode(value)),
    taxId: text(3, 40),
  }).strict(),
])
export type BillingProfile = z.infer<typeof billingProfileSchema>
