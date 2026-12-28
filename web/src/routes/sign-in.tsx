import { Field } from "@base-ui/react/field"
// The sign-in page of the hub (sign-in spec 5.5 and 5.6, issue 05), and the
// pairing screen of a page from the door of a runner. A page with no valid
// cookie shows it, and the pairing link opens it at
// `/pair#<code>`.
//
// The code sits in the fragment of the link, which the browser never sends.
// The page reads it, removes it from the URL and the history at once, and
// sends it in the body of a POST. The hub answers with an `HttpOnly` cookie,
// so no script of the page ever holds the credential.
import {
  sourceInfoSchema,
  type RedeemAnswer,
} from "@jrnxf/tiller/chat/protocol"
import { useQuery } from "@tanstack/react-query"
import * as React from "react"

import { api, ApiRequestError } from "@/api/client"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { atDoor } from "@/lib/shell"

/** The path of the pairing link: `https://<hub>/pair#<code>`. */
export const PAIR_PATH = "/pair"

const hubInfoQuery = {
  queryKey: ["hub-info"],
  queryFn: async () => sourceInfoSchema.parse(await api.get("/v1/info")),
  staleTime: Infinity,
  retry: 1,
} as const

/**
 * The name of this device, from its user agent: "Safari on iPhone", "Chrome
 * on Mac". The installed web app on an iPhone is "Home Screen app on iPhone"
 * (spec 5.6). The owner can rename it in the access list.
 */
export function deviceName(
  userAgent: string,
  options: { standalone: boolean; touch: boolean },
): string {
  const system = /iPhone|iPod/.test(userAgent)
    ? "iPhone"
    : /iPad/.test(userAgent) ||
        // iPadOS sends the user agent of a Mac, but a Mac has no touch.
        (/Macintosh/.test(userAgent) && options.touch)
      ? "iPad"
      : /Android/.test(userAgent)
        ? "Android"
        : /CrOS/.test(userAgent)
          ? "ChromeOS"
          : /Macintosh|Mac OS X/.test(userAgent)
            ? "Mac"
            : /Windows/.test(userAgent)
              ? "Windows"
              : /Linux/.test(userAgent)
                ? "Linux"
                : undefined
  if (options.standalone && (system === "iPhone" || system === "iPad")) {
    return `Home Screen app on ${system}`
  }
  // The order matters: Edge and Opera name Chrome too, and Chrome names
  // Safari.
  const browser = /Edg(?:e|A|iOS)?\//.test(userAgent)
    ? "Edge"
    : /OPR\/|OPiOS\//.test(userAgent)
      ? "Opera"
      : /Firefox\/|FxiOS\//.test(userAgent)
        ? "Firefox"
        : /Chrome\/|CriOS\//.test(userAgent)
          ? "Chrome"
          : /Safari\//.test(userAgent)
            ? "Safari"
            : "Browser"
  return system === undefined ? browser : `${browser} on ${system}`
}

/** The name of this device for a new pairing. */
export function thisDeviceName(): string {
  const standalone =
    window.matchMedia("(display-mode: standalone)").matches ||
    // Safari on iOS marks the installed web app here.
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  return deviceName(navigator.userAgent, {
    standalone,
    touch: navigator.maxTouchPoints > 1,
  })
}

/** The code in a typed value, or in the fragment of a pasted link. */
export function typedCode(value: string): string {
  const hash = value.lastIndexOf("#")
  return (hash === -1 ? value : value.slice(hash + 1)).trim()
}

function errorLine(error: unknown): string {
  if (error instanceof ApiRequestError) {
    if (error.code === "pairing_invalid") {
      return "This code does not work. It may be used or ended. Ask for a new one."
    }
    if (error.code === "pairing_limit") {
      return "Too many failed tries. Wait a minute, then try again."
    }
    if (error.code === "network") return error.message
  }
  return atDoor
    ? "The machine could not sign you in. Try again."
    : "The hub could not sign you in. Try again."
}

/**
 * The page after a sign-in, as an absolute URL of the hub: the page that
 * asked for it, or home. A path that starts with `//` or `/\` names another
 * host to the browser, and `/.//host/` turns into `//host/` once the dot
 * goes. So the answer is an absolute URL, and it is home for each such path.
 */
export function pageAfter(
  location: Pick<Location, "origin" | "pathname" | "search">,
): string {
  const home = new URL("/", location.origin).href
  const { pathname, search } = location
  if (pathname === PAIR_PATH || /^[/\\]{2}/.test(pathname)) return home
  let page: URL
  try {
    page = new URL(pathname + search, location.origin)
  } catch {
    return home
  }
  const sameHub = page.origin === new URL(location.origin).origin
  return sameHub && !page.pathname.startsWith("//") ? page.href : home
}

function SignInSkeleton() {
  return (
    <div data-slot="sign-in-skeleton" className="flex flex-col gap-5">
      {/* Each bar sits in a box of the line height of its text, so the form
          takes the same space. */}
      <div className="flex flex-col gap-1.5">
        <div className="flex h-6 items-center">
          <Skeleton className="h-5 w-56" />
        </div>
        <div className="flex h-5 items-center">
          <Skeleton className="h-3.5 w-64" />
        </div>
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex h-4 items-center">
          <Skeleton className="h-3.5 w-24" />
        </div>
        <Skeleton className="h-10 w-full" />
      </div>
      <Skeleton className="h-10 w-full" />
    </div>
  )
}

/**
 * Takes the code from the fragment of the pairing link, and removes the
 * fragment from the URL and the history. It runs once, when the app loads and
 * before the router reads the URL, so no render and no wait for the hub info
 * leaves the code in the address bar. A failed sign-in leaves none either.
 * Another page keeps its fragment: it holds no code.
 */
function takeLinkCode(): string | null {
  if (typeof window === "undefined") return null
  const { pathname, search, hash } = window.location
  const fragment = hash.slice(1)
  if (pathname !== PAIR_PATH || fragment === "") return null
  window.history.replaceState(window.history.state, "", pathname + search)
  let decoded = fragment
  try {
    decoded = decodeURIComponent(fragment)
  } catch {
    // A broken escape: the hub refuses the code as it is.
  }
  const code = typedCode(decoded)
  return code === "" ? null : code
}

// The code of the pairing link until the form sends it.
let linkCode = takeLinkCode()

function SignInForm({ hubName }: { hubName: string | undefined }) {
  const [code, setCode] = React.useState(linkCode ?? "")
  // The code of the pairing link is on its way from the first render.
  const [sending, setSending] = React.useState(linkCode !== null)
  const [error, setError] = React.useState<string | null>(null)

  // The caller marks the form as sending first.
  const redeem = React.useCallback(async (typed: string) => {
    try {
      await api.post<RedeemAnswer>("/v1/pair/redeem", {
        code: typed,
        kind: "device",
        client: "browser",
        name: thisDeviceName(),
      })
      // A full load: the page and its preloads now carry the cookie.
      window.location.replace(pageAfter(window.location))
    } catch (caught) {
      setError(errorLine(caught))
      setSending(false)
    }
  }, [])

  // The code of the pairing link fills the field, and goes to the hub once.
  React.useEffect(() => {
    if (linkCode === null) return
    const sent = linkCode
    linkCode = null
    // oxlint-disable-next-line react/set-state-in-effect -- the redeem is a request to the hub, and it sets state only after the answer
    void redeem(sent)
  }, [redeem])

  return (
    <form
      data-slot="sign-in-form"
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault()
        const typed = typedCode(code)
        if (typed === "" || sending) return
        setSending(true)
        setError(null)
        void redeem(typed)
      }}
    >
      <div className="flex flex-col gap-1.5">
        <h1 className="text-lg leading-6 font-semibold">
          {hubName === undefined ? "Sign in" : `Sign in to ${hubName}`}
        </h1>
        <p className="text-ui leading-5 text-muted-foreground">
          Type or paste the code from another device.
        </p>
      </div>
      <Field.Root invalid={error !== null} className="flex flex-col gap-2">
        <Field.Label className="text-ui leading-4 font-medium">
          Pairing code
        </Field.Label>
        <Input
          name="code"
          value={code}
          onChange={(event) => {
            setCode(event.target.value)
            setError(null)
          }}
          placeholder="K7M2-9QXA-P4TB"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          autoFocus
          disabled={sending}
          className="h-10"
        />
        {error !== null && (
          <Field.Error
            match
            data-slot="sign-in-error"
            className="text-ui leading-5 text-destructive"
          >
            {error}
          </Field.Error>
        )}
      </Field.Root>
      <Button
        type="submit"
        size="lg"
        className="h-10"
        disabled={sending || typedCode(code) === ""}
      >
        {sending && <Spinner />}
        Sign in
      </Button>
    </form>
  )
}

/** The sign-in page: the name of the hub, the code field and "Sign in". */
export function SignInPage() {
  // A runner gives its name to a paired device only, so the page asks nothing.
  const info = useQuery({ ...hubInfoQuery, enabled: !atDoor })
  return (
    <main
      data-screen="sign-in"
      className="flex min-h-dvh items-start justify-center bg-background px-4 pt-24 pb-10 sm:pt-32"
    >
      <div className="w-full max-w-sm">
        {info.isPending && !atDoor ? (
          <SignInSkeleton />
        ) : (
          // A hub that does not answer its info still takes a code.
          <SignInForm hubName={info.data?.name} />
        )}
      </div>
    </main>
  )
}
