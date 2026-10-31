// lib/bankIntent.js
// "Take me to my bank next." Someone who subscribes during sign-up still has PIN
// setup to get through before they reach the home screen, so the wish to connect
// a bank is parked here and picked up by the home screen once they arrive.

import AsyncStorage from "@react-native-async-storage/async-storage";

const keyFor = (userId) => `pending_bank_connect_${userId}`;

export async function markPendingBankConnect(userId) {
  if (!userId) return;
  try { await AsyncStorage.setItem(keyFor(userId), "1"); } catch { /* best effort */ }
}

// True once, then cleared, so the bank login never opens twice for one purchase.
export async function takePendingBankConnect(userId) {
  if (!userId) return false;
  try {
    if ((await AsyncStorage.getItem(keyFor(userId))) !== "1") return false;
    await AsyncStorage.removeItem(keyFor(userId));
    return true;
  } catch {
    return false;
  }
}
