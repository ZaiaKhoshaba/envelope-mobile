// lib/reviewPrompt.js
// Asks for an App Store / Google Play rating using the stores' own built-in
// pop-up, at a moment the person has just seen Tend work for them.
//
// The rules, so it never nags:
//   - only after a "win" — a pay has been split into envelopes;
//   - never in someone's first few days with the app;
//   - at most once every 120 days (Apple also caps it at 3 times a year, and
//     both stores may quietly decide not to show it at all — that's fine);
//   - never rewarded or conditional on anything: store rules and Australian
//     consumer law both forbid incentivised reviews.
//
// A win is recorded where it happens; the pop-up itself waits until the person
// is back on the home screen, so it never lands on top of another alert.

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as StoreReview from "expo-store-review";

const FIRST_SEEN  = "review_first_seen";
const WINS        = "review_wins";
const LAST_ASKED  = "review_last_asked";

const DAY_MS          = 24 * 60 * 60 * 1000;
const MIN_DAYS_IN_APP = 5;
const MIN_WINS        = 1;
const REASK_AFTER_MS  = 120 * DAY_MS;

// Call once the app has started, so "days with Tend" has a starting point.
export async function noteAppOpened() {
  try {
    if (!(await AsyncStorage.getItem(FIRST_SEEN))) {
      await AsyncStorage.setItem(FIRST_SEEN, String(Date.now()));
    }
  } catch { /* best effort */ }
}

// Something good just happened (a pay was split into envelopes).
export async function recordReviewWin() {
  try {
    const n = Number(await AsyncStorage.getItem(WINS)) || 0;
    await AsyncStorage.setItem(WINS, String(n + 1));
  } catch { /* best effort */ }
}

// Shows the store's rating pop-up if every rule above is met. Safe to call often.
export async function maybeAskForReview() {
  try {
    const [first, wins, last] = await Promise.all([
      AsyncStorage.getItem(FIRST_SEEN),
      AsyncStorage.getItem(WINS),
      AsyncStorage.getItem(LAST_ASKED),
    ]);
    const now = Date.now();
    if (!first || now - Number(first) < MIN_DAYS_IN_APP * DAY_MS) return false;
    if ((Number(wins) || 0) < MIN_WINS) return false;
    if (last && now - Number(last) < REASK_AFTER_MS) return false;

    if (!(await StoreReview.isAvailableAsync())) return false;
    if (!(await StoreReview.hasAction())) return false;

    // Record first: if the pop-up fails we still don't want to retry every visit.
    await AsyncStorage.multiSet([[LAST_ASKED, String(now)], [WINS, "0"]]);
    await StoreReview.requestReview();
    return true;
  } catch {
    return false;
  }
}
