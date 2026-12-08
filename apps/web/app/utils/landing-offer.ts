/** The public package journey starts at the package card, where it is bought. */
export const publicOfferCta = {
  to: '/#pricing',
  labelKey: 'billing.buyPackageNow',
} as const

/** The free-trial journey is handled through business registration. */
export const publicTrialCta = {
  to: '/signup',
  labelKey: 'landing.tryThreePostsFree',
} as const
