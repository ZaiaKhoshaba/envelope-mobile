// app/index.js
import React, { useEffect, useState, useCallback } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  StatusBar,
  SafeAreaView,
  RefreshControl,
  AppState,
} from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { useBudget, buildProportionalPlans } from "../context/BudgetContext";
import { useAuth } from "../context/AuthContext";
import { usePurchase, PLANS } from "../context/PurchaseContext";
import { takePendingBankConnect } from "../lib/bankIntent";
import { noteAppOpened, maybeAskForReview } from "../lib/reviewPrompt";
import { useTheme, makeStyles, spacing, radius, typography } from "../theme";
import * as Haptics from "expo-haptics";
import { Ionicons } from "@expo/vector-icons";
import { getEnvelopeDueDate, projectedIncomeBeforeDate, unsortedSpending } from "../lib/budgetMath";
import { fmt } from "../lib/format";

// ── Helpers ───────────────────────────────────────────────────────────────────

function getTimeOfDay() {
  const h = new Date().getHours();
  if (h < 12) return "morning";
  if (h < 17) return "afternoon";
  return "evening";
}

function initialsOf(user) {
  const source = user?.firstName || user?.name || user?.email || "?";
  const parts = String(source).trim().split(/[\s@._-]+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const second = parts.length > 1 ? parts[1][0] : "";
  return (first + second).toUpperCase();
}

function timeAgo(ts) {
  if (!ts) return "just now";
  const secs = Math.floor((Date.now() - ts) / 1000);
  if (secs < 45) return "just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins || 1}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

/**
 * For each fixed envelope, calculate its proportional shortfall based on
 * projected income before its due date, split proportionally across all
 * fixed commitments. Due-date and forecasting maths live in lib/budgetMath.js.
 *
 * Returns an array of analysis objects — one per fixed envelope with a target.
 */

function getProportionalAnalysis(envelopes, incomeSchedule) {
  const fixedEnvs = envelopes.filter(e => e.type === "fixed" && Number(e.target) > 0);
  if (!fixedEnvs.length) return [];
  const totalTarget = fixedEnvs.reduce((sum, e) => sum + Number(e.target), 0);

  return fixedEnvs.map(env => {
    const proportion     = Number(env.target) / totalTarget;
    const dueDate        = getEnvelopeDueDate(env);
    const projectedTotal = incomeSchedule?.amount && dueDate
      ? projectedIncomeBeforeDate(incomeSchedule, dueDate)
      : 0;
    const proportionalIncome = projectedTotal * proportion;
    const totalAvailable     = Number(env.amount || 0) + proportionalIncome;
    const shortfall          = Math.max(0, Number(env.target) - totalAvailable);
    return { env, proportion, projectedTotal, proportionalIncome, shortfall, isUnderfunded: shortfall > 0.005 };
  });
}

// ── Summary card ──────────────────────────────────────────────────────────────

function SummaryCard({ label, value, valueColor, flex = 1 }) {
  const { colors } = useTheme();
  const s = makeStyles(colors);
  return (
    <View style={[s.card, { flex, minHeight: 80 }]}>
      <Text style={s.label}>{label}</Text>
      <Text style={[s.bigValue, { fontSize: typography.xl, color: valueColor ?? colors.textPrimary }]}>
        {value}
      </Text>
    </View>
  );
}

// ── Quick action button ───────────────────────────────────────────────────────

// These used to be emoji. Apple's emoji glyphs carry a little blank space on
// their right-hand side, so every one of them sat a few points left of centre
// on iPhone no matter how the tile was laid out — the box was centred, the
// drawing inside it wasn't. Line icons have no such quirk, sit dead centre,
// take the theme's colours, and look the same on both platforms. The envelope
// and receipt are the very icons already used for the Envelopes and
// Transactions tabs, so the home screen now points at them in their own
// language.
function QuickActionBtn({ label, icon, onPress, color }) {
  const { colors } = useTheme();
  return (
    <TouchableOpacity
      style={[styles.qaBtn, { backgroundColor: color ?? colors.card, borderColor: colors.border }]}
      onPress={() => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        onPress?.();
      }}
      activeOpacity={0.75}
    >
      <Ionicons name={icon} size={26} color={colors.accent} />
      <Text style={[styles.qaLabel, { color: colors.textPrimary }]}>{label}</Text>
    </TouchableOpacity>
  );
}

// ── Envelope preview row ──────────────────────────────────────────────────────

function EnvelopePreviewRow({ env, colors, analysis }) {
  const isFixed   = env.type === "fixed";
  const isSavings = env.type === "savings";
  const pct       = isSavings
    ? (env.goalAmount > 0 ? Math.min(Number(env.amount) / Number(env.goalAmount), 1) : env.amount > 0 ? 0.35 : 0)
    : env.target > 0 ? Math.min(env.amount / env.target, 1) : 0;
  const item        = analysis?.find(a => a.env.id === env.id);
  const underfunded = item?.isUnderfunded ?? false;
  const pillBg    = isSavings ? colors.successBg : isFixed ? colors.fixedBg  : colors.flexibleBg;
  const pillTxt   = isSavings ? colors.success   : isFixed ? colors.fixed    : colors.flexible;
  const fillColor = isSavings ? colors.success   : isFixed ? colors.fixed    : colors.flexible;

  return (
    <View style={[styles.envRow, { borderBottomColor: colors.border }]}>
      <View style={{ flex: 1 }}>
        {/* Name + type pill + warning */}
        <View style={styles.envTop}>
          <Text style={[styles.envName, { color: colors.textPrimary }]} numberOfLines={1}>
            {env.emoji ? `${env.emoji}  ` : ""}{env.name}
          </Text>
          {underfunded && (
            <Text style={styles.warnIcon}>⚠️</Text>
          )}
          <View style={[styles.pill, { backgroundColor: pillBg }]}>
            <Text style={[styles.pillText, { color: pillTxt }]}>
              {isSavings ? "Savings" : isFixed ? "Fixed" : "Flexible"}
            </Text>
          </View>
        </View>

        {/* Progress bar */}
        <View style={[styles.track, { backgroundColor: colors.cardAlt }]}>
          <View
            style={[styles.fill, { width: `${Math.round(pct * 100)}%`, backgroundColor: fillColor }]}
          />
        </View>

        {/* Balance vs target */}
        {env.target > 0 && (
          <Text style={[styles.envTargetText, { color: colors.textMuted }]}>
            ${fmt(env.amount)} of ${fmt(Number(env.target))}
          </Text>
        )}
      </View>

      {/* Balance */}
      <Text style={[styles.envAmount, { color: colors.textPrimary }]}>
        ${fmt(env.amount)}
      </Text>
    </View>
  );
}

// ── Overallocated warning ─────────────────────────────────────────────────────
// Shown when envelopes hold more money than actually exists — the single most
// important signal in envelope budgeting. Never hide this.

// Two different things make envelopes hold more than the bank, and they need
// opposite actions, so they get different words. Almost always it's spending
// that has left the bank but not yet been taken OUT of an envelope — "Spending
// to sort", which goes straight to those transactions. Only when nothing is
// waiting to be sorted do the envelopes genuinely hold more than there is.
// (Putting money INTO an envelope, even past its target, is never a warning.)
function GapWarning({ gap, toSort, onSort, onEnvelopes, colors }) {
  if (toSort?.total > 0) {
    return (
      <TouchableOpacity
        style={[nudge.wrap, { backgroundColor: colors.warningBg, borderColor: colors.warning }]}
        onPress={onSort}
        activeOpacity={0.8}
      >
        <Text style={nudge.icon}>🧾</Text>
        <View style={{ flex: 1 }}>
          <Text style={[nudge.title, { color: colors.warning }]}>
            Spending to sort: ${fmt(toSort.total)}
          </Text>
          <Text style={[nudge.sub, { color: colors.warning }]}>
            {toSort.count === 1 ? "1 purchase has" : `${toSort.count} purchases have`} left your bank but not yet come out of an envelope.
          </Text>
        </View>
        <Text style={[nudge.arrow, { color: colors.warning }]}>›</Text>
      </TouchableOpacity>
    );
  }
  if (!gap || gap <= 0) return null;
  return (
    <TouchableOpacity
      style={[nudge.wrap, { backgroundColor: colors.dangerBg, borderColor: colors.danger }]}
      onPress={onEnvelopes}
      activeOpacity={0.8}
    >
      <Text style={nudge.icon}>🚨</Text>
      <View style={{ flex: 1 }}>
        <Text style={[nudge.title, { color: colors.danger }]}>
          Your envelopes hold ${fmt(gap)} more than your bank
        </Text>
        <Text style={[nudge.sub, { color: colors.danger }]}>
          Take money out of an envelope so they match what's in your bank.
        </Text>
      </View>
      <Text style={[nudge.arrow, { color: colors.danger }]}>›</Text>
    </TouchableOpacity>
  );
}

// ── Unallocated nudge ─────────────────────────────────────────────────────────

function UnallocatedNudge({ amount, onPress, colors }) {
  if (amount <= 0) return null;
  return (
    <TouchableOpacity
      style={[nudge.wrap, { backgroundColor: colors.accentSoft, borderColor: colors.accent }]}
      onPress={onPress}
      activeOpacity={0.8}
    >
      <Text style={nudge.icon}>💡</Text>
      <View style={{ flex: 1 }}>
        <Text style={[nudge.title, { color: colors.accent }]}>
          ${fmt(amount)} ready to allocate
        </Text>
        <Text style={[nudge.sub, { color: colors.accent }]}>
          Put it into an envelope so every dollar has a job
        </Text>
      </View>
      <Text style={[nudge.arrow, { color: colors.accent }]}>›</Text>
    </TouchableOpacity>
  );
}

// ── Underfunded warning ───────────────────────────────────────────────────────

function UnderfundedWarning({ analysis, onPress, colors }) {
  const [expanded, setExpanded] = React.useState(false);
  const underfunded = (analysis || []).filter(a => a.isUnderfunded);
  if (underfunded.length === 0) return null;

  const totalShortfall = underfunded.reduce((sum, a) => sum + a.shortfall, 0);

  return (
    <View style={[warn.wrap, { backgroundColor: colors.dangerBg, borderColor: colors.danger }]}>
      {/* Header — taps through to envelopes page */}
      <TouchableOpacity style={warn.headerRow} onPress={onPress} activeOpacity={0.8}>
        <Text style={warn.icon}>🔴</Text>
        <View style={{ flex: 1 }}>
          <Text style={[warn.title, { color: colors.danger }]}>
            {underfunded.length} fixed envelope{underfunded.length !== 1 ? "s" : ""} need{underfunded.length === 1 ? "s" : ""} funding
          </Text>
          <Text style={[warn.totalShortfall, { color: colors.danger }]}>
            Total shortfall: ${fmt(totalShortfall)}
          </Text>
        </View>
        <Text style={[warn.arrow, { color: colors.danger }]}>›</Text>
      </TouchableOpacity>

      {/* Expand / collapse */}
      {expanded ? (
        <View style={warn.list}>
          {underfunded.map(({ env, shortfall }) => (
            <Text key={env.id} style={[warn.item, { color: colors.danger }]}>
              {env.emoji ? `${env.emoji} ` : ""}{env.name} — short ${fmt(shortfall)}
            </Text>
          ))}
          <TouchableOpacity
            onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setExpanded(false); }}
            activeOpacity={0.7}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          >
            <Text style={[warn.more, { color: colors.danger }]}>Show less ▲</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <TouchableOpacity
          style={{ paddingHorizontal: spacing.xs, paddingBottom: spacing.xs }}
          onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setExpanded(true); }}
          activeOpacity={0.7}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <Text style={[warn.more, { color: colors.danger }]}>
            Tap to see all {underfunded.length} ▼
          </Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

// ── Allocation plan card ──────────────────────────────────────────────────────
// Shows users exactly how each pay will be split and whether income covers all
// fixed commitments — so they never have to guess where their money is going.

function AllocationPlanCard({ analysis, incomeSchedule, colors }) {
  if (!analysis?.length || !incomeSchedule?.amount) return null;

  const payAmount   = incomeSchedule.amount;
  const totalTarget = analysis.reduce((s, a) => s + Number(a.env.target), 0);
  const totalProjected = analysis.reduce((s, a) => s + a.projectedTotal, 0) / analysis.length; // avg
  const hasShortfall = analysis.some(a => a.isUnderfunded);

  // Per-pay allocation for each envelope
  const plans = buildProportionalPlans(payAmount, analysis.map(a => a.env));

  return (
    <View style={[plan.wrap, { backgroundColor: colors.card, borderColor: colors.border }]}>
      {/* Header */}
      <View style={plan.header}>
        <Text style={[plan.title, { color: colors.textPrimary }]}>💼 Allocation plan</Text>
        <Text style={[plan.sub, { color: colors.textSecondary }]}>
          How each ${fmt(payAmount)} pay is split
        </Text>
      </View>

      {/* Per-envelope rows */}
      {plans.map(p => {
        const item = analysis.find(a => a.env.id === p.envId);
        if (!item) return null;
        const { env, proportion } = item;
        return (
          <View key={env.id} style={[plan.row, { borderTopColor: colors.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={[plan.envName, { color: colors.textPrimary }]} numberOfLines={1}>
                {env.emoji ? `${env.emoji}  ` : ""}{env.name}
              </Text>
              <Text style={[plan.envMeta, { color: colors.textMuted }]}>
                {(proportion * 100).toFixed(1)}% of fixed commitments
              </Text>
            </View>
            <View style={{ alignItems: "flex-end" }}>
              <Text style={[plan.alloc, { color: colors.accent }]}>
                +${fmt(p.allocation)}/pay
              </Text>
              <Text style={[plan.envMeta, { color: colors.textMuted }]}>
                of ${fmt(Number(env.target))} target
              </Text>
            </View>
          </View>
        );
      })}

      {/* Summary footer — only show the positive case; shortfall is surfaced by UnderfundedWarning above */}
      {!hasShortfall && (
        <View style={[plan.footer, { backgroundColor: colors.accentSoft, borderColor: colors.accent }]}>
          <Text style={[plan.footerText, { color: colors.accent }]}>
            ✓  Your scheduled income covers all fixed commitments.
          </Text>
        </View>
      )}
    </View>
  );
}

// ── Connect bank ──────────────────────────────────────────────────────────────

// Bank sync is the paid part of Tend, so this card is also the way into the
// plans: someone who has not subscribed is taken to them first, and only then
// to their bank. It disappears once a bank is linked.
function ConnectBankCard({ subscribed, onPress, colors }) {
  return (
    <View style={[connect.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={[connect.icon, { backgroundColor: colors.accentSoft }]}>
        <Ionicons name="business" size={22} color={colors.accent} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[connect.title, { color: colors.textPrimary }]}>Connect your bank</Text>
        <Text style={[connect.sub, { color: colors.textSecondary }]}>
          {subscribed
            ? "Bring your balance and transactions into Tend."
            : `Part of Tend Premium — ${PLANS.monthly.price}/mo or ${PLANS.annual.price}/yr.`}
        </Text>
      </View>
      <TouchableOpacity
        style={[connect.btn, { backgroundColor: colors.accent }]}
        onPress={onPress}
        activeOpacity={0.85}
        accessibilityRole="button"
        accessibilityLabel="Connect bank"
      >
        <Text style={connect.btnText}>Connect</Text>
      </TouchableOpacity>
    </View>
  );
}

// ── Setup checklist ───────────────────────────────────────────────────────────

function SetupChecklist({ state, router, colors, bankConnected }) {
  const hasIncome        = state.transactions.some(t => t.kind === "income");
  // A connected user never adds manual income — their balance comes from the
  // bank, so a live connection completes this step just as well.
  const step1Done        = hasIncome || bankConnected;
  const hasSchedule      = !!(state.incomeSchedule?.amount && state.incomeSchedule?.frequency);
  const hasEnvelope      = state.envelopes.length > 0;
  const hasAllocated     = state.envelopes.some(e => Number(e.amount) > 0);
  const TOTAL_STEPS      = 4;

  if (step1Done && hasSchedule && hasEnvelope && hasAllocated) return null;

  const doneCount = [step1Done, hasSchedule, hasEnvelope, hasAllocated].filter(Boolean).length;

  const steps = [
    {
      label:   bankConnected ? "Bank connected" : "Enter your bank balance",
      sub:     bankConnected
        ? "Your balance updates automatically from your bank"
        : "Add what's currently in your bank so every dollar is ready to allocate",
      done:    step1Done,
      onPress: () => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        router.push(bankConnected ? "/bank-connect" : "/add-income");
      },
    },
    {
      label:   "Set up income schedule",
      sub:     "Tell us when and how often you get paid",
      done:    hasSchedule,
      onPress: () => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); router.push("/income-schedule"); },
    },
    {
      label:   "Set up an envelope",
      sub:     "Create a bucket for your money to live in",
      done:    hasEnvelope,
      onPress: () => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); router.push("/new-envelope"); },
    },
    {
      label:   "Allocate your funds",
      sub:     "Move money into your envelopes",
      done:    hasAllocated,
      onPress: () => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); router.push("/envelopes"); },
    },
  ];

  return (
    <View style={[setup.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={setup.header}>
        <View>
          <Text style={[setup.title, { color: colors.textPrimary }]}>Get started</Text>
          <Text style={[setup.sub, { color: colors.textSecondary }]}>{doneCount} of {TOTAL_STEPS} steps complete</Text>
        </View>
        <View style={[setup.badge, { backgroundColor: colors.accentSoft }]}>
          <Text style={[setup.badgeText, { color: colors.accent }]}>{doneCount}/{TOTAL_STEPS}</Text>
        </View>
      </View>

      <View style={[setup.track, { backgroundColor: colors.cardAlt }]}>
        <View style={[setup.fill, { width: `${(doneCount / TOTAL_STEPS) * 100}%`, backgroundColor: colors.accent }]} />
      </View>

      {steps.map((step, i) => (
        <TouchableOpacity
          key={i}
          style={[
            setup.step,
            i < steps.length - 1 && { borderBottomWidth: 1, borderBottomColor: colors.border },
            step.done && { opacity: 0.5 },
          ]}
          onPress={step.done ? null : step.onPress}
          activeOpacity={step.done ? 1 : 0.7}
        >
          <View style={[
            setup.circle,
            { borderColor: step.done ? colors.success : colors.border,
              backgroundColor: step.done ? colors.successBg : "transparent" },
          ]}>
            {step.done
              ? <Text style={{ color: colors.success, fontSize: 12, fontWeight: "700" }}>✓</Text>
              : <Text style={{ color: colors.textMuted, fontSize: 11, fontWeight: "600" }}>{i + 1}</Text>
            }
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[setup.stepLabel, {
              color: step.done ? colors.textSecondary : colors.textPrimary,
              textDecorationLine: step.done ? "line-through" : "none",
            }]}>
              {step.label}
            </Text>
            {!step.done && (
              <Text style={[setup.stepSub, { color: colors.textSecondary }]}>{step.sub}</Text>
            )}
          </View>
          {!step.done && <Text style={{ color: colors.textMuted, fontSize: 18 }}>›</Text>}
        </TouchableOpacity>
      ))}
    </View>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

// "8:40am" for today, "Mon 8:40am" for any other day.
function whenShort(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "last";
  const time = d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })
    .replace(/\s/g, "").toLowerCase();
  if (d.toDateString() === new Date().toDateString()) return time;
  return `${d.toLocaleDateString("en-AU", { weekday: "short" })} ${time}`;
}

// Shown to friends and family testing the app: the daily bank refresh is an
// early-access limit from our data provider, not the finished product.
// What someone sees when they pull down again and the day's refresh is gone.
// It states the limit and nothing else: the old wording called this a testing
// build and promised unlimited refreshes at launch, which stops being true the
// day Tend goes on sale. It deliberately names no interval for the automatic
// updates either — the bank decides when those arrive, so any number here
// would be a promise Tend cannot keep.
const TESTING_NOTE =
  "You can pull in new transactions once every 24 hours. New ones also arrive on their own as your bank sends them through.";

export default function Home() {
  const router  = useRouter();
  const { colors, isDark, toggle } = useTheme();
  const { total, allocated, unallocated, overallocated, state, bankBalance, lastBalanceSync, balanceAsOf, balanceDetail, bankConnectedAt, refreshBankBalance, requestBankRefresh, importBankTransactions } = useBudget();
  const { isAuthenticated, loading, user } = useAuth();
  const { hasBankAccess } = usePurchase();

  useEffect(() => {
    if (!loading && !isAuthenticated) router.replace("/login");
  }, [loading, isAuthenticated]);

  // Keep the bank balance fresh: pull-to-refresh, on screen focus, and when the
  // app returns to the foreground (e.g. after a "transactions synced" alert).
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState(null);
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    setRefreshNote(null);
    // With a bank connected, pulling down now asks the bank for new
    // transactions rather than re-reading what Fiskil already had.
    let res = { ok: true, code: "local" };
    if (bankBalance != null) {
      res = await requestBankRefresh();
    } else {
      await Promise.all([refreshBankBalance(), importBankTransactions()]);
    }
    if (res.code === "daily_limit") {
      const at = res.availableAt ? new Date(res.availableAt) : null;
      const when = at && !Number.isNaN(at.getTime())
        ? at.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })
        : null;
      setRefreshNote(TESTING_NOTE + (when ? ` The next one is available from ${when}.` : ""));
    } else if (res.code === "refresh_failed") {
      setRefreshNote("Your bank didn't answer that request. Your next automatic update still arrives as usual.");
    } else if (res.code === "still_working") {
      setRefreshNote("Your bank is still working on it. This can take a few minutes — we'll let you know when it lands.");
    }
    setRefreshing(false);
  }, [bankBalance, requestBankRefresh, refreshBankBalance, importBankTransactions]);

  useFocusEffect(
    useCallback(() => {
      if (bankBalance != null) refreshBankBalance();
    }, [bankBalance, refreshBankBalance])
  );

  useEffect(() => {
    const sub = AppState.addEventListener("change", (st) => {
      if (st === "active" && bankBalance != null) { refreshBankBalance(); importBankTransactions(); }
    });
    return () => sub.remove();
  }, [bankBalance, refreshBankBalance, importBankTransactions]);

  // Poll while the user is actually looking at this screen. Focus and foreground
  // events only fire when they navigate or switch apps — sit on the home screen
  // after moving money and nothing would update, which reads as the app being
  // wrong rather than simply not having asked the bank again yet.
  useFocusEffect(
    useCallback(() => {
      if (bankBalance == null) return undefined;
      const id = setInterval(() => {
        refreshBankBalance();
        importBankTransactions();
      }, 60_000);
      return () => clearInterval(id);
    }, [bankBalance, refreshBankBalance, importBankTransactions])
  );

  // Someone who subscribed during sign-up still had PIN setup to get through;
  // now that they have reached the home screen, take them on to their bank.
  useFocusEffect(
    useCallback(() => {
      if (!user?.id || !hasBankAccess || bankBalance != null) return undefined;
      let live = true;
      takePendingBankConnect(user.id).then((pending) => {
        if (live && pending) router.push("/bank-connect?auto=1");
      });
      return () => { live = false; };
    }, [user?.id, hasBankAccess, bankBalance, router])
  );

  // A rating request, at most now and then, after Tend has just done its job
  // (see lib/reviewPrompt.js). Waits a moment so it never collides with the
  // screen appearing or with another prompt such as the bank login above.
  useFocusEffect(
    useCallback(() => {
      if (!isAuthenticated) return undefined;
      noteAppOpened();
      const id = setTimeout(() => { maybeAskForReview(); }, 1500);
      return () => clearTimeout(id);
    }, [isAuthenticated])
  );

  if (loading || !isAuthenticated) return null;

  const envelopes   = state?.envelopes ?? [];
  const fixedEnvs   = envelopes.filter(e => e.type === "fixed").slice(0, 2);
  const flexEnvs    = envelopes.filter(e => e.type === "flexible").slice(0, 2);
  const savingsEnvs = envelopes.filter(e => e.type === "savings").slice(0, 2);
  const previewEnvs = [...fixedEnvs, ...flexEnvs, ...savingsEnvs];

  const allocatedPct = total > 0 ? Math.round((allocated / total) * 100) : 0;

  // Spending that has left the bank but not yet come out of an envelope — the
  // same rule the transactions list uses, so the two always agree.
  const toSort        = unsortedSpending(state?.transactions, bankConnectedAt);
  const bankConnected = bankBalance != null;

  // Use firstName field if available (new accounts), fall back to splitting display name
  const firstName = user?.firstName || (user?.name ? user.name.split(" ")[0] : null);

  // Proportional analysis — computed once, shared by warning + preview rows + plan card
  const analysis = getProportionalAnalysis(envelopes, state.incomeSchedule);

  const s = makeStyles(colors);

  return (
    <SafeAreaView style={[s.screen]}>
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} />

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ padding: spacing.lg, paddingBottom: 40, gap: spacing.lg }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />
        }
      >

        {/* ── Header ── */}
        <View style={styles.header}>
          <View>
            <Text style={[styles.greeting, { color: colors.textSecondary }]}>
              Good {getTimeOfDay()}{firstName ? `, ${firstName}` : ""} 👋
            </Text>
            <Text style={[styles.appName, { color: colors.textPrimary }]}>Tend</Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
            <TouchableOpacity
              style={[styles.themeToggle, { backgroundColor: colors.card, borderColor: colors.border }]}
              onPress={toggle}
              activeOpacity={0.8}
            >
              <Text style={{ fontSize: 18 }}>{isDark ? "☀️" : "🌙"}</Text>
            </TouchableOpacity>

            {/* Your account — name, plan, linked banks, log out */}
            <TouchableOpacity
              style={[styles.themeToggle, { backgroundColor: colors.accent, borderColor: colors.accent }]}
              onPress={() => router.push("/profile")}
              activeOpacity={0.8}
              accessibilityLabel="Your account"
            >
              <Text style={{ color: "#fff", fontSize: 15, fontWeight: "700" }}>
                {initialsOf(user)}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* ── Connect bank — until one is linked ── */}
        {!bankConnected && (
          <ConnectBankCard
            subscribed={hasBankAccess}
            colors={colors}
            onPress={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              router.push(hasBankAccess ? "/bank-connect?auto=1" : "/paywall");
            }}
          />
        )}

        {/* ── Setup checklist ── */}
        <SetupChecklist state={state} router={router} colors={colors} bankConnected={bankBalance != null} />

        {/* ── Balance hero card ── */}
        <View style={[styles.heroCard, { backgroundColor: colors.accent }]}>
          <Text style={styles.heroLabel}>Total balance</Text>
          <Text style={styles.heroValue}>${fmt(total)}</Text>
          {bankBalance != null && (
            <Text style={{ color: "rgba(255,255,255,0.85)", fontSize: typography.xs, marginTop: 4, marginBottom: 2 }}>
              {refreshing
                ? "Checking with your bank…"
                : /* Age of the BANK's figure, not of our request. Asking again does
                     not make the bank's data newer, so reporting our fetch time
                     made stale CDR data look current. */
                  `Updated ${timeAgo(
                    balanceAsOf ? Date.parse(balanceAsOf) : lastBalanceSync
                  )} · pull down to check again`}
            </Text>
          )}
          {/* The bank's own balance only refreshes twice a day, and a manual
              refresh brings transactions but not the balance. So the figure
              above is the bank's last balance brought forward by everything
              since — say so, rather than pass a calculation off as the bank's. */}
          {bankBalance != null && !refreshing && balanceDetail?.sinceCount > 0 && balanceDetail?.syncedAt && (
            <Text style={{ color: "rgba(255,255,255,0.75)", fontSize: typography.xs, marginBottom: 2 }}>
              {`Includes ${balanceDetail.sinceCount} transaction${balanceDetail.sinceCount === 1 ? "" : "s"} since your bank's ${whenShort(balanceDetail.syncedAt)} balance`}
            </Text>
          )}
          <View style={styles.heroBarTrack}>
            <View style={[styles.heroBarFill, { width: `${allocatedPct}%` }]} />
          </View>
          <View style={styles.heroBarLabels}>
            <Text style={styles.heroBarText}>Allocated {allocatedPct}%</Text>
            <Text style={styles.heroBarText}>Free {100 - allocatedPct}%</Text>
          </View>
        </View>

        {/* ── Note from the last pull-to-refresh (early access / testing) ── */}
        {refreshNote && (
          <View style={[s.card, { backgroundColor: colors.accentSoft, borderColor: colors.accent, padding: spacing.md }]}>
            <Text style={{ color: colors.textSecondary, fontSize: typography.sm, lineHeight: 18 }}>
              {refreshNote}
            </Text>
          </View>
        )}

        {/* ── Summary row ── */}
        <View style={s.cardRow}>
          <SummaryCard
            label="Allocated"
            value={`$${fmt(allocated)}`}
            valueColor={colors.accent}
          />
          {/* Money with no job yet. Never shown negative: when envelopes hold
              more than the bank, the banner below says why in plain words. */}
          <SummaryCard
            label="Ready to allocate"
            value={`$${fmt(Math.max(unallocated, 0))}`}
            valueColor={
              unallocated < 0   ? colors.danger   // envelopes exceed the bank → see banner
            : unallocated === 0 ? colors.success  // every dollar has a job ✓
            :                     colors.warning  // money waiting for a job
            }
          />
        </View>

        {/* ── Spending to sort / envelopes exceed the bank — never hidden ── */}
        <GapWarning
          gap={overallocated}
          toSort={toSort}
          onSort={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); router.push("/transactions"); }}
          onEnvelopes={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); router.push("/envelopes"); }}
          colors={colors}
        />

        {/* ── Unallocated nudge ── */}
        <UnallocatedNudge
          amount={unallocated}
          onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); router.push("/envelopes"); }}
          colors={colors}
        />

        {/* ── Underfunded fixed envelopes warning ── */}
        <UnderfundedWarning
          analysis={analysis}
          onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); router.push("/envelopes"); }}
          colors={colors}
        />

        {/* ── Allocation plan card ── */}
        <AllocationPlanCard
          analysis={analysis}
          incomeSchedule={state.incomeSchedule}
          colors={colors}
        />

        {/* ── Quick actions ── */}
        <View>
          <Text style={[s.sectionTitle, { marginTop: 0, marginBottom: spacing.md }]}>Quick actions</Text>
          <View style={styles.qaGrid}>
            {/* Income arrives from the bank on its own, and is already in the
                balance as ready to allocate. Typing it in as well would record
                the same pay twice — the bank's own row does the split. */}
            {!bankConnected && (
              <QuickActionBtn icon="arrow-down-circle-outline" label="Add income" onPress={() => router.push("/add-income")} />
            )}
            {/* With a bank connected, every spend arrives from the bank — adding
                one by hand as well would take it out of an envelope twice. */}
            {!bankConnected && (
              <QuickActionBtn icon="arrow-up-circle-outline"   label="Add spend"  onPress={() => router.push("/add-spend")} />
            )}
            <QuickActionBtn   icon="mail-outline"     label="New envelope" onPress={() => router.push("/new-envelope")} />
            <QuickActionBtn   icon="calendar-outline" label="Pay schedule" onPress={() => router.push("/income-schedule")} />
            <QuickActionBtn   icon="sync-outline"     label="Cycle"        onPress={() => router.push("/cycle")} />
            <QuickActionBtn   icon="receipt-outline"  label="Transactions" onPress={() => router.push("/transactions")} />
          </View>
        </View>

        {/* ── Envelope preview ── */}
        {previewEnvs.length > 0 && (
          <View>
            <View style={styles.sectionRow}>
              <Text style={[s.sectionTitle, { marginTop: 0, marginBottom: 0 }]}>Envelopes</Text>
              <TouchableOpacity onPress={() => router.push("/envelopes")}>
                <Text style={[styles.seeAll, { color: colors.accent }]}>See all →</Text>
              </TouchableOpacity>
            </View>
            <View style={[s.card, { padding: 0, overflow: "hidden", marginTop: spacing.sm }]}>
              {previewEnvs.map(env => (
                <EnvelopePreviewRow key={env.id} env={env} colors={colors} analysis={analysis} />
              ))}
            </View>
          </View>
        )}

      </ScrollView>
    </SafeAreaView>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  greeting: {
    fontSize: typography.sm,
    fontWeight: typography.medium,
  },
  appName: {
    fontSize: typography.xxl,
    fontWeight: typography.heavy,
    marginTop: 2,
  },
  themeToggle: {
    width: 42,
    height: 42,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },

  heroCard: {
    borderRadius: radius.xl,
    padding: spacing.xl,
  },
  heroLabel: {
    color: "rgba(255,255,255,0.75)",
    fontSize: typography.sm,
    fontWeight: typography.medium,
    textTransform: "uppercase",
    letterSpacing: 0.8,
    marginBottom: spacing.xs,
  },
  heroValue: {
    color: "#fff",
    fontSize: typography.hero,
    fontWeight: typography.heavy,
    marginBottom: spacing.lg,
  },
  heroBarTrack: {
    height: 6,
    backgroundColor: "rgba(255,255,255,0.25)",
    borderRadius: radius.pill,
    overflow: "hidden",
    marginBottom: spacing.sm,
  },
  heroBarFill: {
    height: "100%",
    backgroundColor: "#fff",
    borderRadius: radius.pill,
  },
  heroBarLabels: { flexDirection: "row", justifyContent: "space-between" },
  heroBarText: {
    color: "rgba(255,255,255,0.8)",
    fontSize: typography.xs,
    fontWeight: typography.medium,
  },

  qaGrid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  qaBtn: {
    width: "31%",
    aspectRatio: 1,
    borderRadius: radius.lg,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
  },
  qaLabel: { fontSize: typography.xs, fontWeight: typography.semibold, textAlign: "center" },

  sectionRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  seeAll: { fontSize: typography.sm, fontWeight: typography.semibold },

  envRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    gap: spacing.md,
  },
  envTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginBottom: spacing.xs,
  },
  envName: {
    fontSize: typography.md,
    fontWeight: typography.semibold,
    flex: 1,
  },
  warnIcon: { fontSize: 13 },
  pill: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
  },
  pillText: { fontSize: typography.xs, fontWeight: typography.bold },
  track: { height: 4, borderRadius: radius.pill, overflow: "hidden" },
  fill:  { height: "100%", borderRadius: radius.pill },
  envTargetText: { fontSize: typography.xs, marginTop: 4 },
  envAmount: {
    fontSize: typography.md,
    fontWeight: typography.bold,
    minWidth: 70,
    textAlign: "right",
  },
});

const nudge = StyleSheet.create({
  wrap: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: spacing.md,
    gap: spacing.sm,
  },
  icon:  { fontSize: 20 },
  title: { fontSize: typography.sm, fontWeight: typography.bold },
  sub:   { fontSize: typography.xs, marginTop: 2, opacity: 0.85 },
  arrow: { fontSize: 20, fontWeight: typography.bold },
});

const warn = StyleSheet.create({
  wrap: {
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: spacing.md,
    gap: spacing.sm,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  icon:  { fontSize: 14 },
  title: { fontSize: typography.sm, fontWeight: typography.bold, flex: 1 },
  arrow: { fontSize: 18, fontWeight: typography.bold },
  list:          { gap: 4, paddingLeft: spacing.xs },
  item:          { fontSize: typography.xs, opacity: 0.9 },
  totalShortfall:{ fontSize: typography.xs, fontWeight: typography.bold, marginTop: 2, opacity: 0.85 },
  more:          { fontSize: typography.xs, fontWeight: typography.bold, marginTop: 2, textDecorationLine: "underline" },
});

const plan = StyleSheet.create({
  wrap: {
    borderRadius: radius.xl,
    borderWidth: 1,
    overflow: "hidden",
  },
  header: {
    padding: spacing.lg,
    gap: 2,
  },
  title: { fontSize: typography.md, fontWeight: typography.heavy },
  sub:   { fontSize: typography.xs },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderTopWidth: 1,
    gap: spacing.sm,
  },
  envName: { fontSize: typography.sm, fontWeight: typography.semibold },
  envMeta: { fontSize: typography.xs, marginTop: 1 },
  alloc:   { fontSize: typography.sm, fontWeight: typography.bold },
  footer: {
    margin: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    padding: spacing.md,
  },
  footerText: { fontSize: typography.xs, fontWeight: typography.medium, lineHeight: 18 },
});

const connect = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    borderRadius: radius.xl,
    borderWidth: 1,
    padding: spacing.lg,
  },
  icon: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  title: { fontSize: typography.md, fontWeight: typography.heavy },
  sub:   { fontSize: typography.xs, marginTop: 2, lineHeight: 16 },
  btn: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.pill,
  },
  btnText: { color: "#fff", fontSize: typography.sm, fontWeight: typography.bold },
});

const setup = StyleSheet.create({
  card: {
    borderRadius: radius.xl,
    borderWidth: 1,
    padding: spacing.lg,
    gap: spacing.md,
  },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  title:  { fontSize: typography.lg, fontWeight: typography.heavy },
  sub:    { fontSize: typography.xs, marginTop: 2 },
  badge: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radius.pill,
  },
  badgeText: { fontSize: typography.sm, fontWeight: typography.bold },
  track: { height: 4, borderRadius: radius.pill, overflow: "hidden" },
  fill:  { height: "100%", borderRadius: radius.pill },
  step: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: spacing.sm,
    gap: spacing.md,
  },
  circle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  stepLabel: { fontSize: typography.sm, fontWeight: typography.semibold },
  stepSub:   { fontSize: typography.xs, marginTop: 2 },
});
