// How the page knows that the native phone app shows it. The app adds one word
// to the user agent of its web view, so the page needs no script of the app and
// the app gives the page no bridge.

/** The word in the user agent. */
export const PHONE_APP_AGENT = "TillerPhone"
