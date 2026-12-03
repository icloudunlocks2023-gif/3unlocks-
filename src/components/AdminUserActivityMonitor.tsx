import React, { useState, useEffect, useMemo } from 'react';
import { 
  Activity, 
  ArrowLeft, 
  Wifi, 
  Globe, 
  MapPin, 
  Search,
  X,
  ShieldCheck,
  Trash2,
  AlertTriangle,
  Loader2,
  CheckCircle2,
  Clock
} from 'lucide-react';
import { db } from '../firebase';
import { collection, onSnapshot, doc, deleteDoc, getDocs, writeBatch } from 'firebase/firestore';
import { UserSession, UserActivity } from '../types';
import { isAdminEmail, markCurrentDeviceAsAdmin } from '../utils/activityTracker';

interface AdminUserActivityMonitorProps {
  userEmail?: string;
  onBack?: () => void;
}

export default function AdminUserActivityMonitor({ userEmail, onBack }: AdminUserActivityMonitorProps) {
  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [activities, setActivities] = useState<UserActivity[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [showDeleteAllModal, setShowDeleteAllModal] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Always mark this browser / machine as an administrator workstation
  useEffect(() => {
    markCurrentDeviceAsAdmin();
  }, []);

  // Helper to identify any admin session/activity
  const isExcludedAdmin = (email?: string | null, userId?: string | null): boolean => {
    if (isAdminEmail(email)) return true;
    const cleanEmail = email?.toLowerCase().trim() || '';
    if (cleanEmail.includes('krystim') || cleanEmail.includes('iunlockapple')) return true;
    const cleanUid = userId?.toUpperCase() || '';
    if (cleanUid === 'USR-USRKRYST' || cleanUid === 'USR-ADMIN') return true;
    return false;
  };

  // Parse any stored timestamp (ISO with/without Z, Firestore Timestamp, or epoch) into a UTC-accurate Date
  const parseActivityTimestamp = (raw: unknown): Date | null => {
    if (raw === null || raw === undefined || raw === '') return null;
    try {
      // 1. Firestore Timestamp instance (.toDate())
      if (typeof raw === 'object' && raw !== null) {
        const obj = raw as { toDate?: () => Date; seconds?: number; _seconds?: number; nanoseconds?: number };
        if (typeof obj.toDate === 'function') {
          const d = obj.toDate();
          return Number.isNaN(d.getTime()) ? null : d;
        }
        const secs = typeof obj.seconds === 'number' ? obj.seconds : obj._seconds;
        if (typeof secs === 'number') {
          const ns = typeof obj.nanoseconds === 'number' ? obj.nanoseconds : 0;
          const d = new Date(secs * 1000 + Math.floor(ns / 1e6));
          return Number.isNaN(d.getTime()) ? null : d;
        }
      }

      // 2. Numeric epoch (ms or seconds)
      if (typeof raw === 'number') {
        const ms = raw < 1e12 ? raw * 1000 : raw;
        const d = new Date(ms);
        return Number.isNaN(d.getTime()) ? null : d;
      }

      if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!trimmed) return null;

        // Pure numeric string
        if (/^\d+(\.\d+)?$/.test(trimmed)) {
          const num = Number(trimmed);
          const ms = num < 1e12 ? num * 1000 : num;
          const d = new Date(ms);
          return Number.isNaN(d.getTime()) ? null : d;
        }

        // ISO/SQL datetime string without an explicit timezone suffix -> interpret as UTC
        const isoLikeNoTz = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?$/;
        if (isoLikeNoTz.test(trimmed)) {
          const d = new Date(trimmed.replace(' ', 'T') + 'Z');
          return Number.isNaN(d.getTime()) ? null : d;
        }

        // Standard ISO string with Z or +/-HH:MM offset, or RFC date string
        const d = new Date(trimmed);
        if (!Number.isNaN(d.getTime())) {
          return d;
        }
      }
    } catch {
      return null;
    }
    return null;
  };

  // Resolve the authoritative UTC Date for an activity/session, preferring Firestore serverTimestamp when present
  // and normalizing skewed future client timestamps (>30m ahead of admin clock) to their past occurrence.
  const getEffectiveTimestampDate = (
    rawTimestamp: unknown,
    serverTimestampVal?: unknown,
    referenceNowMs: number = Date.now()
  ): Date | null => {
    const serverDate = parseActivityTimestamp(serverTimestampVal);
    if (serverDate) return serverDate;

    const parsed = parseActivityTimestamp(rawTimestamp);
    if (!parsed) return null;

    let ms = parsed.getTime();
    const DAY_MS = 24 * 60 * 60 * 1000;
    const FUTURE_SKEW_THRESHOLD_MS = 30 * 60 * 1000;

    if (ms - referenceNowMs > FUTURE_SKEW_THRESHOLD_MS) {
      while (ms > referenceNowMs) {
        ms -= DAY_MS;
      }
      return new Date(ms);
    }

    return parsed;
  };

  // 1. Real-time Firestore subscription to user_sessions
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'user_sessions'), (snapshot) => {
      const list: UserSession[] = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data() as UserSession;
        list.push(data);
      });
      // Sort sessions by lastActive desc
      list.sort((a, b) => (parseActivityTimestamp(b.lastActive)?.getTime() || 0) - (parseActivityTimestamp(a.lastActive)?.getTime() || 0));
      setSessions(list);
      setLoading(false);
    }, (err) => {
      console.warn("User sessions subscription error:", err);
      setLoading(false);
    });

    return () => unsub();
  }, []);

  // 2. Real-time Firestore subscription to user_activities feed
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'user_activities'), (snapshot) => {
      const list: UserActivity[] = [];
      snapshot.forEach((docSnap) => {
        list.push({ id: docSnap.id, ...docSnap.data() } as UserActivity);
      });
      // Sort activities by timestamp desc (latest activity on top!)
      list.sort((a, b) => (parseActivityTimestamp(b.timestamp)?.getTime() || 0) - (parseActivityTimestamp(a.timestamp)?.getTime() || 0));
      setActivities(list);
    }, (err) => {
      console.warn("User activities subscription error:", err);
    });

    return () => unsub();
  }, []);

  const [now, setNow] = useState(Date.now());
  const [timeMode, setTimeMode] = useState<'device' | '12h' | '24h'>(() => {
    try {
      return (localStorage.getItem('3u_feed_time_mode') as 'device' | '12h' | '24h') || 'device';
    } catch {
      return 'device';
    }
  });

  const handleSetTimeMode = (mode: 'device' | '12h' | '24h') => {
    setTimeMode(mode);
    try {
      localStorage.setItem('3u_feed_time_mode', mode);
    } catch (e) {}
  };

  // Live 1-second ticker to sync feed time and admin device clock second-by-second
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Helper: Determine if user was active within the last 5 minutes (300,000 ms)
  // An online user will ONLY be removed from the Active Sessions Now section when they take more than 5 minutes without clicking any button or taking an action.
  const isUserActiveLast5Mins = (session: UserSession): boolean => {
    const parsed = parseActivityTimestamp(session.lastActiveServer ?? session.lastActive);
    if (!parsed) return false;
    const activeTime = parsed.getTime();
    const diffMs = now - activeTime;
    return diffMs >= -60 * 1000 && diffMs <= 5 * 60 * 1000;
  };

  // Filter active sessions strictly to non-admin users active in the last 5 minutes
  // and DEDUPLICATE so that the same user NEVER appears more than once.
  const activeSessions = useMemo(() => {
    const active = sessions.filter((s) => !isExcludedAdmin(s.email, s.userId) && isUserActiveLast5Mins(s));

    // Sort by lastActive descending so the most recent interaction is prioritized
    active.sort(
      (a, b) =>
        (parseActivityTimestamp(b.lastActiveServer ?? b.lastActive)?.getTime() || 0) -
        (parseActivityTimestamp(a.lastActiveServer ?? a.lastActive)?.getTime() || 0)
    );

    const seenUsers = new Set<string>();
    const uniqueSessions: UserSession[] = [];

    for (const session of active) {
      const email = session.email?.trim().toLowerCase();
      let userKey = '';

      // If there is a real email, treat the email as the single source of truth for the user
      if (email && email.includes('@') && !email.startsWith('visitor_') && !email.startsWith('guest_')) {
        userKey = `email:${email}`;
      } else if (session.userId && !session.userId.startsWith('USR-VISITOR')) {
        userKey = `userId:${session.userId}`;
      } else {
        userKey = `session:${session.uid || session.ipAddress || 'unknown'}`;
      }

      if (!seenUsers.has(userKey)) {
        seenUsers.add(userKey);
        uniqueSessions.push(session);
      }
    }

    return uniqueSessions;
  }, [sessions, now]);

  // Clean up older duplicate session documents, expired sessions, and purge any admin records from Firestore
  useEffect(() => {
    if (sessions.length === 0 && activities.length === 0) return;

    // 1. Purge any admin sessions in Firestore so they never persist
    sessions.forEach(async (s) => {
      if (isExcludedAdmin(s.email, s.userId) && s.uid) {
        try {
          await deleteDoc(doc(db, 'user_sessions', s.uid));
        } catch (err) {}
      }
    });

    // 2. Purge any admin activity entries in Firestore
    activities.forEach(async (act) => {
      if (isExcludedAdmin(act.email, act.userId) && act.id) {
        try {
          await deleteDoc(doc(db, 'user_activities', act.id));
        } catch (err) {}
      }
    });

    // 3. Purge sessions where more than 5 minutes have passed without interaction
    sessions.forEach(async (s) => {
      if (!isUserActiveLast5Mins(s) && s.uid) {
        try {
          await deleteDoc(doc(db, 'user_sessions', s.uid));
        } catch (err) {
          console.debug('Expired session cleanup:', err);
        }
      }
    });

    // 4. Purge older duplicate session documents for the same user
    const emailGroups: Record<string, UserSession[]> = {};
    sessions.forEach((s) => {
      const email = s.email?.trim().toLowerCase();
      if (email && email.includes('@') && !email.startsWith('visitor_') && !email.startsWith('guest_')) {
        if (!emailGroups[email]) emailGroups[email] = [];
        emailGroups[email].push(s);
      }
    });

    Object.values(emailGroups).forEach((group) => {
      if (group.length > 1) {
        // Sort newest first
        group.sort((a, b) => (parseActivityTimestamp(b.lastActive)?.getTime() || 0) - (parseActivityTimestamp(a.lastActive)?.getTime() || 0));
        // Keep the newest session (index 0); purge older duplicate documents (index 1+)
        const staleDuplicates = group.slice(1);
        staleDuplicates.forEach(async (dup) => {
          if (dup.uid) {
            try {
              await deleteDoc(doc(db, 'user_sessions', dup.uid));
            } catch (err) {
              console.debug('Session cleanup notice:', err);
            }
          }
        });
      }
    });
  }, [sessions, activities, now]);

  // Filter & sort activities (strictly non-admin, latest on top)
  const filteredActivities = useMemo(() => {
    const nonAdminActivities = activities.filter((act) => !isExcludedAdmin(act.email, act.userId));
    const sorted = [...nonAdminActivities].sort((a, b) => {
      const aTime = getEffectiveTimestampDate(a.timestamp, a.serverCreatedAt, now)?.getTime() || 0;
      const bTime = getEffectiveTimestampDate(b.timestamp, b.serverCreatedAt, now)?.getTime() || 0;
      return bTime - aTime;
    });
    if (!searchQuery.trim()) return sorted;
    const q = searchQuery.toLowerCase();
    return sorted.filter((act) => 
      (act.email && act.email.toLowerCase().includes(q)) ||
      (act.userId && act.userId.toLowerCase().includes(q)) ||
      (act.action && act.action.toLowerCase().includes(q)) ||
      (act.page && act.page.toLowerCase().includes(q)) ||
      (act.ipAddress && act.ipAddress.includes(q)) ||
      (act.country && act.country.toLowerCase().includes(q))
    );
  }, [activities, searchQuery, now]);

  // Resolve the admin's local device timezone so all dates/times match Admin Device Time
  const adminTimeZone = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return undefined;
    }
  }, []);

  const formatInAdminTimezone = (date: Date) => {
    let timeStr = '';
    if (timeMode === '12h') {
      timeStr = date.toLocaleTimeString([], {
        timeZone: adminTimeZone,
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      });
    } else if (timeMode === '24h') {
      timeStr = date.toLocaleTimeString([], {
        timeZone: adminTimeZone,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });
    } else {
      // Auto: uses the admin device's system preference, locale, and timezone
      timeStr = date.toLocaleTimeString([], {
        timeZone: adminTimeZone,
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
      });
    }

    const dateStr = date.toLocaleDateString([], {
      timeZone: adminTimeZone,
      month: 'short',
      day: 'numeric',
    });

    return { timeStr, dateStr };
  };

  // Live clock string for admin device time indicator
  const currentAdminDeviceTime = useMemo(() => {
    const { timeStr, dateStr } = formatInAdminTimezone(new Date(now));
    return `${timeStr} (${dateStr})`;
  }, [now, timeMode, adminTimeZone]);

  // Format feed time to match admin device clock, timezone & locale exactly (including historical records)
  const formatFeedTime = (rawTimestamp?: unknown, serverTimestampVal?: unknown) => {
    if (
      (rawTimestamp === null || rawTimestamp === undefined || rawTimestamp === '') &&
      !serverTimestampVal
    ) {
      return { time: '-', date: '', relative: '', full: '-' };
    }
    try {
      const date = getEffectiveTimestampDate(rawTimestamp, serverTimestampVal, now);
      if (!date) {
        const fallback = typeof rawTimestamp === 'string' ? rawTimestamp : '-';
        return { time: fallback, date: '', relative: '', full: fallback };
      }

      const { timeStr, dateStr } = formatInAdminTimezone(date);

      // Relative elapsed time against current admin device clock
      const diffSec = Math.max(0, Math.floor((now - date.getTime()) / 1000));
      let relativeStr = 'Just now';
      if (diffSec < 10) relativeStr = 'Just now';
      else if (diffSec < 60) relativeStr = `${diffSec}s ago`;
      else if (diffSec < 3600) relativeStr = `${Math.floor(diffSec / 60)}m ago`;
      else if (diffSec < 86400) relativeStr = `${Math.floor(diffSec / 3600)}h ago`;
      else relativeStr = `${Math.floor(diffSec / 86400)}d ago`;

      return {
        time: timeStr,
        date: dateStr,
        relative: relativeStr,
        full: `${timeStr} (${dateStr})`
      };
    } catch {
      const fallback = typeof rawTimestamp === 'string' ? rawTimestamp : '-';
      return { time: fallback, date: '', relative: '', full: fallback };
    }
  };

  // Permanently delete all activity and session records from Firestore
  const handleDeleteAllRecords = async () => {
    setIsDeleting(true);
    try {
      // 1. Fetch all activity feed logs
      const actSnap = await getDocs(collection(db, 'user_activities'));
      // 2. Fetch all user session records
      const sessSnap = await getDocs(collection(db, 'user_sessions'));

      const allDocRefs = [
        ...actSnap.docs.map((d) => d.ref),
        ...sessSnap.docs.map((d) => d.ref),
      ];

      if (allDocRefs.length === 0) {
        setActivities([]);
        setSessions([]);
        setShowDeleteAllModal(false);
        setToastMessage('No records found to delete.');
        setTimeout(() => setToastMessage(null), 3500);
        return;
      }

      // Firestore batches can handle up to 500 writes
      const BATCH_SIZE = 450;
      for (let i = 0; i < allDocRefs.length; i += BATCH_SIZE) {
        const batch = writeBatch(db);
        const chunk = allDocRefs.slice(i, i + BATCH_SIZE);
        chunk.forEach((ref) => {
          batch.delete(ref);
        });
        await batch.commit();
      }

      // Reset state for instantaneous UI update
      setActivities([]);
      setSessions([]);
      setShowDeleteAllModal(false);
      setToastMessage(`Permanently deleted ${allDocRefs.length} records.`);
      setTimeout(() => setToastMessage(null), 4000);
    } catch (err: any) {
      console.error('Failed to permanently delete records:', err);
      alert('Failed to delete records: ' + (err?.message || 'Unknown error occurred.'));
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="space-y-6 text-slate-800 font-sans pb-10">
      
      {/* 1. Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          {onBack && (
            <button
              onClick={onBack}
              className="p-2.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 transition cursor-pointer shadow-xs"
              title="Go Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <h1 className="text-2xl font-extrabold text-slate-900 tracking-tight">
            User Activity & Live Monitoring
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <div className="flex items-center gap-1.5 bg-blue-50/90 text-blue-700 px-3 py-1.5 rounded-full border border-blue-200/80 text-xs font-semibold">
            <ShieldCheck className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span>Admin Accounts & Devices Excluded</span>
          </div>

          {/* Delete All Records Permanently Button */}
          <button
            onClick={() => setShowDeleteAllModal(true)}
            disabled={isDeleting || (activities.length === 0 && sessions.length === 0)}
            className="flex items-center gap-1.5 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200/90 px-3.5 py-1.5 rounded-full text-xs font-semibold shadow-xs cursor-pointer transition disabled:opacity-40 disabled:cursor-not-allowed"
            title="Permanently delete all activity feed logs and session records"
          >
            <Trash2 className="w-3.5 h-3.5 text-red-600 shrink-0" />
            <span>Delete All Records</span>
          </button>

          <button
            onClick={() => {
              sessions.forEach(async (s) => {
                if (isExcludedAdmin(s.email, s.userId) && s.uid) {
                  try { await deleteDoc(doc(db, 'user_sessions', s.uid)); } catch (err) {}
                }
              });
              activities.forEach(async (act) => {
                if (isExcludedAdmin(act.email, act.userId) && act.id) {
                  try { await deleteDoc(doc(db, 'user_activities', act.id)); } catch (err) {}
                }
              });
            }}
            className="flex items-center gap-1.5 bg-white text-slate-600 hover:text-slate-900 px-3 py-1.5 rounded-full border border-slate-200 text-xs font-semibold shadow-xs cursor-pointer transition"
            title="Clean all administrative test entries from Firestore"
          >
            <Trash2 className="w-3.5 h-3.5 text-slate-400" />
            <span>Purge Admin Records</span>
          </button>

          <div className="flex items-center gap-2 bg-slate-100/80 px-3.5 py-1.5 rounded-full border border-slate-200/60 text-xs font-semibold text-slate-600">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
            <span>Live Updates Enabled</span>
          </div>
        </div>
      </div>

      {/* 2. Active Sessions Now Section */}
      <div className="bg-[#f0fdf4]/50 border border-emerald-100/80 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-slate-900 font-bold text-base">
          <div className="flex items-center gap-2">
            <Wifi className="w-5 h-5 text-emerald-600" />
            <h2>Active Sessions Now ({activeSessions.length})</h2>
          </div>
          <div className="text-[11px] font-semibold text-emerald-800 bg-emerald-100/80 border border-emerald-200/80 px-2.5 py-1 rounded-full flex items-center gap-1.5 shadow-2xs">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            <span>Active until &gt; 5 mins without clicking</span>
          </div>
        </div>

        {activeSessions.length === 0 ? (
          <div className="bg-white rounded-xl p-5 text-center border border-slate-150 text-xs text-slate-400 font-medium">
            No users are currently online (inactive for &gt; 5 minutes).
          </div>
        ) : (
          <div className="flex flex-wrap gap-4">
            {activeSessions.map((session) => (
              <div
                key={session.uid}
                className="bg-white rounded-2xl border border-slate-150 p-4 shadow-xs space-y-2.5 w-full sm:w-72 relative"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900 text-xs truncate max-w-[170px]" title={session.email}>
                    {session.email}
                  </span>
                  <span className="bg-emerald-100/90 text-emerald-800 text-[9px] font-black px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0">
                    ONLINE
                  </span>
                </div>

                <div className="text-[10px] font-mono text-slate-400">
                  UID: {session.userId || (session.uid ? session.uid.substring(0, 8) : 'N/A')}
                </div>

                <div className="space-y-1 text-xs">
                  <div className="flex items-center gap-1.5 text-slate-600 font-medium">
                    <MapPin className="w-3.5 h-3.5 text-red-400 shrink-0" />
                    <span>{session.country || 'Kenya'}</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[#1E4DFF] font-mono font-medium">
                    <Globe className="w-3.5 h-3.5 shrink-0" />
                    <span>{session.ipAddress || '129.222.147.144'}</span>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100">
                  <div className="flex items-center justify-between text-[9px] font-extrabold uppercase font-mono tracking-wider text-slate-400 mb-0.5">
                    <span>LAST INTERACTION</span>
                    {(session.lastActiveServer || session.lastActive) && (
                      <span className="text-[#1E4DFF] font-semibold lowercase">
                        {(() => {
                          const parsed = parseActivityTimestamp(session.lastActiveServer ?? session.lastActive);
                          if (!parsed) return 'just now';
                          const diffSec = Math.max(0, Math.floor((now - parsed.getTime()) / 1000));
                          if (diffSec < 10) return 'just now';
                          if (diffSec < 60) return `${diffSec}s ago`;
                          return `${Math.floor(diffSec / 60)}m ago`;
                        })()}
                      </span>
                    )}
                  </div>
                  <p className="text-xs font-medium text-slate-700 italic truncate">
                    "{session.lastAction || (session.currentPage ? `Visited /${session.currentPage}` : 'Clicked: OK / Proceed')}"
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Real-time Activity Feed (Last 200) Section */}
      <div className="bg-white rounded-2xl border border-slate-150 shadow-xs overflow-hidden">
        
        {/* Card Header with Live Admin Device Clock & Controls */}
        <div className="px-6 py-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2.5">
              <Activity className="w-5 h-5 text-[#1E4DFF]" />
              <h2 className="font-bold text-slate-900 text-base tracking-tight">
                Real-time Activity Feed (Last 200)
              </h2>
            </div>

            {/* Live Admin Device Clock */}
            <div 
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-blue-50/80 border border-blue-200/70 text-blue-900 text-xs font-mono font-semibold shadow-2xs"
              title="This clock reflects your current admin device workstation time"
            >
              <Clock className="w-3.5 h-3.5 text-[#1E4DFF] animate-pulse shrink-0" />
              <span className="text-slate-500 font-sans font-bold text-[10px] uppercase hidden sm:inline">Admin Device Time:</span>
              <span className="font-bold text-[#1E4DFF]">{currentAdminDeviceTime}</span>
            </div>

            {/* Time format selector */}
            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200/80 text-[10px] font-semibold">
              <button
                type="button"
                onClick={() => handleSetTimeMode('device')}
                className={`px-2 py-0.5 rounded-md transition cursor-pointer ${
                  timeMode === 'device' 
                    ? 'bg-white text-[#1E4DFF] shadow-xs font-bold' 
                    : 'text-slate-500 hover:text-slate-800'
                }`}
                title="Match current device clock format"
              >
                Device (Auto)
              </button>
              <button
                type="button"
                onClick={() => handleSetTimeMode('12h')}
                className={`px-2 py-0.5 rounded-md transition cursor-pointer ${
                  timeMode === '12h' 
                    ? 'bg-white text-[#1E4DFF] shadow-xs font-bold' 
                    : 'text-slate-500 hover:text-slate-800'
                }`}
                title="12-Hour format (AM / PM)"
              >
                12h AM/PM
              </button>
              <button
                type="button"
                onClick={() => handleSetTimeMode('24h')}
                className={`px-2 py-0.5 rounded-md transition cursor-pointer ${
                  timeMode === '24h' 
                    ? 'bg-white text-[#1E4DFF] shadow-xs font-bold' 
                    : 'text-slate-500 hover:text-slate-800'
                }`}
                title="24-Hour military format"
              >
                24h
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 w-full lg:w-auto">
            <div className="relative flex-1 lg:w-60">
              <Search className="absolute left-3 top-2.5 w-3.5 h-3.5 text-slate-400" />
              <input
                type="text"
                placeholder="Search activity..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 border border-slate-200 rounded-xl text-xs font-medium text-slate-800 focus:outline-none focus:border-[#1E4DFF] bg-slate-50/50"
              />
              {searchQuery && (
                <button 
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <button
              onClick={() => setShowDeleteAllModal(true)}
              disabled={isDeleting || (activities.length === 0 && sessions.length === 0)}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200/80 rounded-xl text-xs font-semibold transition cursor-pointer shrink-0 shadow-xs disabled:opacity-40 disabled:cursor-not-allowed"
              title="Permanently delete all records"
            >
              <Trash2 className="w-3.5 h-3.5 text-red-600 shrink-0" />
              <span className="hidden sm:inline">Delete All</span>
            </button>
          </div>
        </div>

        {/* Table View */}
        {loading ? (
          <div className="p-12 text-center text-slate-400 text-xs animate-pulse">
            Loading real-time activity stream...
          </div>
        ) : filteredActivities.length === 0 ? (
          <div className="p-12 text-center space-y-1">
            <p className="text-xs font-bold text-slate-500">No activity events recorded.</p>
            <p className="text-[11px] text-slate-400">User actions will stream here live in real-time.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[720px] md:min-w-0 md:table-fixed">
              <thead>
                <tr className="bg-slate-50/70 border-b border-slate-100 text-xs font-semibold text-slate-700">
                  <th className="py-3.5 px-3 lg:px-4 w-[145px] md:w-[155px] lg:w-[170px] shrink-0">Time</th>
                  <th className="py-3.5 px-3 lg:px-4 w-[160px] md:w-[180px] lg:w-[200px]">User</th>
                  <th className="py-3.5 px-3 lg:px-4 w-[120px] md:w-[125px] lg:w-[135px] shrink-0">Network</th>
                  <th className="py-3.5 px-3 lg:px-4 w-[90px] md:w-[95px] lg:w-[105px] shrink-0">Country</th>
                  <th className="py-3.5 px-3 lg:px-4 w-auto min-w-[150px]">Action</th>
                  <th className="py-3.5 px-3 lg:px-4 w-[110px] md:w-[120px] lg:w-[130px] shrink-0">Path</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs font-medium text-slate-700">
                {filteredActivities.slice(0, 200).map((act) => {
                  const formattedTime = formatFeedTime(act.timestamp, act.serverCreatedAt);
                  const rawPath = act.page || '/client-portal';
                  const displayPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;

                  return (
                    <tr key={act.id} className="hover:bg-slate-50/60 transition-colors">
                      
                      {/* Time */}
                      <td className="py-3.5 px-3 lg:px-4 whitespace-nowrap">
                        <div className="font-mono font-bold text-slate-800 text-xs">
                          {formattedTime.time}
                        </div>
                        {formattedTime.date && (
                          <div className="text-[10px] text-slate-400 font-sans flex items-center gap-1 mt-0.5">
                            <span>({formattedTime.date})</span>
                            {formattedTime.relative && (
                              <>
                                <span>•</span>
                                <span className="text-[#1E4DFF] font-medium">{formattedTime.relative}</span>
                              </>
                            )}
                          </div>
                        )}
                      </td>

                      {/* User */}
                      <td className="py-3.5 px-3 lg:px-4 min-w-0">
                        <div className="font-bold text-slate-900 text-xs truncate" title={act.email || act.username || 'Anonymous User'}>
                          {act.email || act.username || 'Anonymous User'}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 mt-0.5 truncate" title={act.userId || act.uid}>
                          {act.userId || (act.uid ? `${act.uid.substring(0, 8)}...` : 'sBpNWXjH...')}
                        </div>
                      </td>

                      {/* Network */}
                      <td className="py-3.5 px-3 lg:px-4 whitespace-nowrap">
                        <div className="text-[#1E4DFF] font-mono text-xs font-medium flex items-center gap-1.5" title={act.ipAddress || '129.222.147.144'}>
                          <Globe className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{act.ipAddress || '129.222.147.144'}</span>
                        </div>
                      </td>

                      {/* Country */}
                      <td className="py-3.5 px-3 lg:px-4 whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 text-slate-700 bg-slate-50 text-xs font-medium px-2 py-0.5 rounded-full border border-slate-200/80">
                          <span className="w-1.5 h-1.5 rounded-full bg-red-400 shrink-0" />
                          <span className="truncate max-w-[70px] lg:max-w-[85px]">{act.country || 'Kenya'}</span>
                        </span>
                      </td>

                      {/* Action */}
                      <td className="py-3.5 px-3 lg:px-4 text-slate-800 font-medium text-xs min-w-0">
                        <div className="flex flex-col gap-0.5 min-w-0">
                          <span className="font-semibold text-slate-900 truncate" title={act.action}>
                            {act.action}
                          </span>
                          {Boolean(act.details) && (
                            <span className="text-[11px] text-slate-500 font-mono truncate" title={act.details}>
                              {act.details}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Path */}
                      <td className="py-3.5 px-3 lg:px-4 min-w-0">
                        <span 
                          className="bg-slate-100 text-slate-600 text-[11px] font-mono px-2 py-0.5 rounded border border-slate-200/60 inline-block truncate max-w-full"
                          title={displayPath}
                        >
                          {displayPath}
                        </span>
                      </td>

                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

      </div>

      {/* Permanent Deletion Confirmation Modal */}
      {showDeleteAllModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-red-100 text-red-600 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-bold text-slate-900">
                  Delete All Records Permanently?
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  This will permanently delete all {activities.length} activity feed records and {sessions.length} user session records from the database.
                </p>
                <p className="text-[11px] font-semibold text-red-600">
                  This action cannot be undone.
                </p>
              </div>
            </div>

            <div className="pt-2 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowDeleteAllModal(false)}
                disabled={isDeleting}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-xl transition cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteAllRecords}
                disabled={isDeleting}
                className="px-4 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 disabled:bg-red-400 rounded-xl shadow-xs transition flex items-center gap-1.5 cursor-pointer"
              >
                {isDeleting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Deleting Permanently...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Yes, Delete All Permanently</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Success Toast */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-50 bg-slate-900 text-white px-4 py-2.5 rounded-xl shadow-xl flex items-center gap-2 text-xs font-medium border border-slate-700 animate-in fade-in slide-in-from-bottom-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

    </div>
  );
}
