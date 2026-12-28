// web-push 4.0.0 ships no types. This is the part that tiller uses.
declare module "web-push" {
  export type PushSubscription = {
    endpoint: string
    keys: { p256dh: string; auth: string }
  }
  export type SendOptions = {
    vapidDetails?: { subject: string; publicKey: string; privateKey: string }
    TTL?: number
    urgency?: "very-low" | "low" | "normal" | "high"
  }
  export function generateVAPIDKeys(): {
    publicKey: string
    privateKey: string
  }
  /** The signed and encrypted request of one push. It sends nothing. */
  export function generateRequestDetails(
    subscription: PushSubscription,
    payload?: string | Buffer | null,
    options?: SendOptions,
  ): {
    method: "POST"
    headers: Record<string, string | number>
    body: Buffer | null
    endpoint: string
  }
}
