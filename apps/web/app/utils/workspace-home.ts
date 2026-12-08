type WorkspaceHomeState = {
  base: string
  hasContext: boolean
  onboarding: number
  onboardingSkipped: boolean
  // A package chosen on the public site before signing up is waiting to be paid.
  pendingPurchase?: boolean
}

export function workspaceHomeDestination(state: WorkspaceHomeState) {
  if (!state.hasContext) return '/onboarding'
  if (!state.onboardingSkipped && state.onboarding < 3) return '/onboarding'
  return state.pendingPurchase ? `${state.base}/billing` : `${state.base}/overview`
}
