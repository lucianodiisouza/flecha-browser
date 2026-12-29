/**
 * How many unread messages a mail tab has, for the badge on its favorite. Read from the title
 * the page gives itself ("Inbox (3) - me@example.com - Gmail"), so nothing is asked of the
 * mail's server or read from its page.
 */

export function isGmail(url: string) {
  try {
    return new URL(url).hostname === 'mail.google.com';
  } catch {
    return false;
  }
}

/**
 * The inbox's unread count, or undefined where the title doesn't tell: an open message's title
 * is its subject, which can have a "(3)" of its own, and other labels count their own mail.
 * Gmail changes the address before the title, so the two agree whenever the title changes.
 */
export function gmailUnread(url: string, title: string): number | undefined {
  if (!isGmail(url) || !/^(#inbox(\/p\d+)?)?(\?.*)?$/.test(new URL(url).hash)) return undefined;
  // While it loads the title is only "Gmail": the account's address says the inbox is there.
  if (!/ - \S+@\S+ - /.test(title)) return undefined;
  const count = /^[^(]*\(([\d.,\s]+)\) - /.exec(title)?.[1];
  return count ? Number(count.replace(/\D/g, '')) : 0;
}
