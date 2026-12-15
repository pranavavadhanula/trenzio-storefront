import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useShop } from '../context/ShopContext';
import { getProductRoutePath } from '../services/productCatalog.mjs';
import {
  authApi,
  AdminCustomer,
  AdminOrder,
  AdminStats,
  BackupSummary,
  PrintroveOverview,
} from '../services/authClient';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  LogOut,
  Package,
  Palette,
  RefreshCw,
  Save,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Truck,
  Users,
} from 'lucide-react';

type AdminTab = 'overview' | 'orders' | 'customers' | 'catalog' | 'printrove' | 'settings';
type AuthState = 'checking' | 'out' | 'in';

const ORDER_STATUSES = [
  'pending',
  'paid',
  'processing',
  'quality_check',
  'dispatched',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'cancelled',
] as const;

const STATUS_LABELS: Record<string, string> = {
  pending: 'Awaiting payment',
  paid: 'Paid',
  processing: 'Processing',
  quality_check: 'Quality check',
  dispatched: 'Dispatched',
  in_transit: 'In transit',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

const STATUS_STYLES: Record<string, string> = {
  pending: 'bg-amber-50 text-amber-800 border-amber-200',
  paid: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  processing: 'bg-sky-50 text-sky-800 border-sky-200',
  quality_check: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  dispatched: 'bg-violet-50 text-violet-800 border-violet-200',
  in_transit: 'bg-blue-50 text-blue-800 border-blue-200',
  out_for_delivery: 'bg-cyan-50 text-cyan-800 border-cyan-200',
  delivered: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  cancelled: 'bg-red-50 text-red-700 border-red-200',
};

function formatINR(value: number) {
  return `₹${Number(value || 0).toLocaleString('en-IN')}`;
}

function formatDate(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/* ------------------------------------------------------------------ */
/* Inline order editor                                                 */
/* ------------------------------------------------------------------ */

const OrderCard: React.FC<{
  order: AdminOrder;
  onSave: (id: string, patch: Partial<AdminOrder>) => Promise<void>;
  onPrintroveSubmit: (id: string) => Promise<void>;
  onPrintroveSync: (id: string) => Promise<void>;
}> = ({ order, onSave, onPrintroveSubmit, onPrintroveSync }) => {
  const [status, setStatus] = useState(order.status);
  const [tracking, setTracking] = useState(order.trackingNumber || '');
  const [address, setAddress] = useState(order.shippingAddress || '');
  const [notes, setNotes] = useState(order.adminNotes || '');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [fulfillmentBusy, setFulfillmentBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setStatus(order.status);
    setTracking(order.trackingNumber || '');
    setAddress(order.shippingAddress || '');
    setNotes(order.adminNotes || '');
  }, [order.id, order.status, order.trackingNumber, order.shippingAddress, order.adminNotes]);

  const dirty =
    status !== order.status ||
    tracking !== (order.trackingNumber || '') ||
    address !== (order.shippingAddress || '') ||
    notes !== (order.adminNotes || '');

  const handleSave = async () => {
    setSaving(true);
    setError('');
    try {
      await onSave(order.id, {
        status,
        trackingNumber: tracking,
        shippingAddress: address,
        adminNotes: notes,
      });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err: any) {
      setError(err?.message || 'Could not update this order.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="border border-[#DDD8CE] bg-[#FAF8F5] p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-[#DDD8CE]/70 pb-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-mono font-bold text-sm text-[#171717]">{order.id}</span>
            <span
              className={`px-2.5 py-0.5 border rounded text-[10px] uppercase tracking-wider font-bold ${
                STATUS_STYLES[order.status] || STATUS_STYLES.pending
              }`}
            >
              {STATUS_LABELS[order.status] || order.status}
            </span>
            {order.couponCode && (
              <span className="px-2 py-0.5 bg-[#171717] text-white text-[10px] font-mono uppercase">
                {order.couponCode}
              </span>
            )}
          </div>
          <span className="text-[11px] text-[#706B64] block mt-1">
            Placed {formatDate(order.createdAt)}
            {order.paidAt ? ` · Paid ${formatDate(order.paidAt)}` : ''}
          </span>
        </div>
        <div className="text-left sm:text-right">
          <span className="font-serif text-xl font-bold text-[#171717]">{formatINR(order.totalINR)}</span>
          <span className="text-[10px] text-[#706B64] block font-mono">
            Sub {formatINR(order.subtotalINR)} · Ship {formatINR(order.shippingINR)} · Off{' '}
            {formatINR(order.discountINR)}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        <div>
          <span className="text-[#8C867D] uppercase tracking-wider text-[10px] block mb-1">Customer</span>
          <strong className="text-[#171717] block">{order.customerName || 'Guest'}</strong>
          <span className="text-[#706B64] block break-all">{order.customerEmail || 'No email'}</span>
          <span className="text-[#706B64] block">{order.customerPhone || 'No phone'}</span>
        </div>
        <div>
          <span className="text-[#8C867D] uppercase tracking-wider text-[10px] block mb-1">Items</span>
          <div className="space-y-1">
            {order.items.length === 0 && <span className="text-[#706B64]">No line items</span>}
            {order.items.map((item, index) => (
              <div key={`${order.id}-${index}`} className="text-[#171717] leading-snug">
                {item.quantity} × {item.name}
                <span className="text-[#706B64]"> · {item.size} / {item.color}</span>
              </div>
            ))}
          </div>
        </div>
        <div>
          <span className="text-[#8C867D] uppercase tracking-wider text-[10px] block mb-1">Payment &amp; Printrove</span>
          <span className="font-mono text-[11px] text-[#171717] block break-all">
            {order.razorpayPaymentId || 'Not captured'}
          </span>
          <span className="text-[10px] text-[#706B64] block mt-1">
            Razorpay order: {order.razorpayOrderId || '—'}
          </span>
          {order.printroveSubmissionStatus && order.printroveSubmissionStatus !== 'none' && (
            <div className="mt-2 pt-2 border-t border-[#DDD8CE]/60 space-y-0.5 text-[10px]">
              <span className="font-mono text-[#171717] block">
                Printrove: <strong>{order.printroveSubmissionStatus}</strong>
                {order.printroveOrderNumber ? ` (#${order.printroveOrderNumber})` : ''}
              </span>
              {order.printroveStatus && (
                <span className="text-[#706B64] block">
                  Fulfillment: {order.printroveStatus}
                  {order.printroveCourier ? ` · ${order.printroveCourier}` : ''}
                </span>
              )}
              {order.printroveTrackingUrl && (
                <a
                  href={order.printroveTrackingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#171717] underline inline-flex items-center gap-1"
                >
                  Live courier tracking <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
              {order.printroveLastError && (
                <span className="text-red-700 block">
                  {order.printroveErrorCode ? `[${order.printroveErrorCode}] ` : ''}
                  {order.printroveLastError}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-3 border-t border-[#DDD8CE]/70">
        <label className="text-[10px] uppercase tracking-widest text-[#706B64] font-semibold">
          Fulfilment status
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="mt-1 w-full px-3 py-2 border border-[#DDD8CE] bg-white text-xs text-[#171717] font-normal normal-case tracking-normal"
          >
            {ORDER_STATUSES.map((value) => (
              <option key={value} value={value}>
                {STATUS_LABELS[value]}
              </option>
            ))}
          </select>
        </label>

        <label className="text-[10px] uppercase tracking-widest text-[#706B64] font-semibold">
          Tracking number
          <input
            value={tracking}
            onChange={(e) => setTracking(e.target.value)}
            placeholder="e.g. BLUEDART-8941203"
            className="mt-1 w-full px-3 py-2 border border-[#DDD8CE] bg-white text-xs text-[#171717] font-normal normal-case tracking-normal"
          />
        </label>

        <label className="text-[10px] uppercase tracking-widest text-[#706B64] font-semibold md:col-span-2">
          Shipping address
          <textarea
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            rows={2}
            placeholder="Customer delivery address"
            className="mt-1 w-full px-3 py-2 border border-[#DDD8CE] bg-white text-xs text-[#171717] font-normal normal-case tracking-normal"
          />
        </label>

        <label className="text-[10px] uppercase tracking-widest text-[#706B64] font-semibold md:col-span-2">
          Internal notes
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            placeholder="Private notes (not shown to the customer)"
            className="mt-1 w-full px-3 py-2 border border-[#DDD8CE] bg-white text-xs text-[#171717] font-normal normal-case tracking-normal"
          />
        </label>
      </div>

      {error && (
        <div className="flex items-center gap-2 text-[11px] text-red-700 bg-red-50 border border-red-200 px-3 py-2">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {!order.printroveOrderId &&
            order.status !== 'pending' &&
            order.status !== 'cancelled' &&
            order.items.some((i) => i.source === 'printrove' || String(i.productId).startsWith('printrove-')) && (
              <button
                type="button"
                disabled={fulfillmentBusy}
                onClick={async () => {
                  setFulfillmentBusy(true);
                  setError('');
                  try {
                    await onPrintroveSubmit(order.id);
                  } catch (err: any) {
                    setError(err?.message || 'Printrove submission failed.');
                  } finally {
                    setFulfillmentBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 border border-[#171717] bg-white text-[#171717] text-[10px] uppercase tracking-wider font-semibold hover:bg-[#171717] hover:text-white disabled:opacity-40 cursor-pointer"
              >
                {fulfillmentBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Palette className="w-3 h-3" />}
                <span>{order.printroveSubmissionStatus === 'failed' ? 'Retry Printrove' : 'Submit to Printrove'}</span>
              </button>
            )}

          {order.printroveOrderId && (
            <button
              type="button"
              disabled={fulfillmentBusy}
              onClick={async () => {
                setFulfillmentBusy(true);
                setError('');
                try {
                  await onPrintroveSync(order.id);
                } catch (err: any) {
                  setError(err?.message || 'Could not refresh tracking.');
                } finally {
                  setFulfillmentBusy(false);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-[#DDD8CE] bg-white text-[#171717] text-[10px] uppercase tracking-wider font-semibold hover:border-[#171717] disabled:opacity-40 cursor-pointer"
            >
              {fulfillmentBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
              <span>Sync Printrove Tracking</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2">
          {saved && (
            <span className="text-[11px] text-emerald-700 flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" /> Saved
            </span>
          )}
          <button
            onClick={handleSave}
            disabled={saving || !dirty}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#171717] text-white text-[11px] uppercase tracking-wider font-semibold hover:bg-[#333333] disabled:opacity-40 cursor-pointer"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>Save order</span>
          </button>
        </div>
      </div>
    </div>
  );
};

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export const AdminDashboardPage: React.FC = () => {
  const { products, formatPrice, isSyncingPrintrove, syncPrintrove } = useShop();

  const [authState, setAuthState] = useState<AuthState>('checking');
  const [adminEmail, setAdminEmail] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [authLoading, setAuthLoading] = useState(false);

  const [activeTab, setActiveTab] = useState<AdminTab>('overview');

  const [orders, setOrders] = useState<AdminOrder[]>([]);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState('');
  const [orderQuery, setOrderQuery] = useState('');
  const [orderStatus, setOrderStatus] = useState('');

  const [stats, setStats] = useState<AdminStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);

  const [customers, setCustomers] = useState<AdminCustomer[]>([]);
  const [customersLoading, setCustomersLoading] = useState(false);

  const [designs, setDesigns] = useState<any[]>([]);
  const [designsLoading, setDesignsLoading] = useState(false);
  const [printroveOverview, setPrintroveOverview] = useState<PrintroveOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [shopifyPushLoading, setShopifyPushLoading] = useState(false);
  const [syncStatus, setSyncStatus] = useState('');

  const [backups, setBackups] = useState<BackupSummary[]>([]);
  const [backupsLoading, setBackupsLoading] = useState(false);
  const [backupStatus, setBackupStatus] = useState('');

  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);

    return () => {
      document.head.removeChild(meta);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    authApi
      .adminMe()
      .then((admin) => {
        if (cancelled) return;
        if (admin) {
          setAdminEmail(admin.email);
          setEmailInput(admin.email);
          setAuthState('in');
        } else {
          setAuthState('out');
        }
      })
      .catch(() => {
        if (!cancelled) setAuthState('out');
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const loadOrders = async (query = orderQuery, status = orderStatus) => {
    setOrdersLoading(true);
    setOrdersError('');
    try {
      const result = await authApi.adminOrders({ q: query || undefined, status: status || undefined });
      setOrders(result.orders);
      setStatusCounts(result.statusCounts);
    } catch (err: any) {
      setOrdersError(err?.message || 'Could not load orders.');
    } finally {
      setOrdersLoading(false);
    }
  };

  const loadStats = async () => {
    setStatsLoading(true);
    try {
      setStats(await authApi.adminStats());
    } catch {
      setStats(null);
    } finally {
      setStatsLoading(false);
    }
  };

  const loadCustomers = async () => {
    setCustomersLoading(true);
    try {
      setCustomers(await authApi.adminCustomers());
    } catch {
      setCustomers([]);
    } finally {
      setCustomersLoading(false);
    }
  };

  const loadDesigns = async () => {
    setDesignsLoading(true);
    try {
      setDesigns(await authApi.adminDesigns());
    } catch {
      setDesigns([]);
    } finally {
      setDesignsLoading(false);
    }
  };

  const loadPrintroveOverview = async () => {
    setOverviewLoading(true);
    try {
      setPrintroveOverview(await authApi.adminPrintroveStatus());
    } catch {
      setPrintroveOverview(null);
    } finally {
      setOverviewLoading(false);
    }
  };

  const loadBackups = async () => {
    setBackupsLoading(true);
    try {
      setBackups(await authApi.adminBackups());
    } catch {
      setBackups([]);
    } finally {
      setBackupsLoading(false);
    }
  };

  useEffect(() => {
    if (authState !== 'in') return;
    loadStats();
    loadOrders('', '');
    loadCustomers();
    loadBackups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState]);

  useEffect(() => {
    if (authState === 'in' && activeTab === 'printrove') {
      if (designs.length === 0) loadDesigns();
      if (!printroveOverview) loadPrintroveOverview();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState, activeTab]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthLoading(true);
    setAuthError('');
    try {
      const admin = await authApi.adminLogin(emailInput.trim(), passwordInput);
      setAdminEmail(admin.email);
      setPasswordInput('');
      setAuthState('in');
    } catch (err: any) {
      setAuthError(err?.message || 'Could not sign in.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLogout = async () => {
    await authApi.adminLogout().catch(() => undefined);
    setAuthState('out');
    setOrders([]);
    setStats(null);
    setCustomers([]);
    setDesigns([]);
    setBackups([]);
  };

  const handleSaveOrder = async (id: string, patch: Partial<AdminOrder>) => {
    const updated = await authApi.adminUpdateOrder({
      id,
      status: patch.status,
      trackingNumber: patch.trackingNumber,
      shippingAddress: patch.shippingAddress,
      adminNotes: patch.adminNotes,
    });
    setOrders((previous) => previous.map((order) => (order.id === id ? updated : order)));
    loadStats();
  };

  const handlePrintroveOrderSubmit = async (id: string) => {
    const result = await authApi.adminSubmitOrderToPrintrove(id);
    if (result.order) {
      setOrders((previous) => previous.map((o) => (o.id === id ? result.order! : o)));
    }
    if (!result.submitted && result.error) {
      throw new Error(result.error);
    }
    loadStats();
  };

  const handlePrintroveOrderSync = async (id: string) => {
    const updated = await authApi.adminSyncOrderPrintrove(id);
    setOrders((previous) => previous.map((o) => (o.id === id ? updated : o)));
    loadStats();
  };

  const handleSync = async () => {
    setSyncStatus('Syncing the Printrove product catalog…');
    const result = await syncPrintrove();
    if (result) {
      const stats = result.stats;
      setSyncStatus(
        `Catalog sync complete: ${result.productsCount} products` +
          (stats
            ? ` · ${stats.newProductsCount} new · ${stats.updatedProductsCount} updated · ${stats.unavailableProductsCount} unavailable · ${stats.archivedProductsCount} archived`
            : '')
      );
      await Promise.all([loadDesigns(), loadPrintroveOverview(), loadOrders()]);
    } else {
      setSyncStatus('Sync did not complete. Check PRINTROVE_API_TOKEN and try again.');
    }
    setTimeout(() => setSyncStatus(''), 7000);
  };

  const handlePushToShopify = async () => {
    setShopifyPushLoading(true);
    setSyncStatus('Syncing Printrove products to Shopify…');
    try {
      const res = await authApi.adminPrintroveSyncShopify();
      if (res.status === 'action_required') {
        setSyncStatus(`Shopify push needs setup: ${res.reason}`);
      } else {
        setSyncStatus(`Shopify sync finished (${res.mode || res.status}).`);
      }
      await loadPrintroveOverview();
    } catch (err: any) {
      setSyncStatus(err?.message || 'Shopify sync failed.');
    } finally {
      setShopifyPushLoading(false);
      setTimeout(() => setSyncStatus(''), 8000);
    }
  };

  const handleCreateBackup = async () => {
    setBackupStatus('Creating snapshot…');
    try {
      const backup = await authApi.adminCreateBackup('manual');
      setBackups((previous) => [backup, ...previous]);
      setBackupStatus(`Snapshot ${backup.id} created.`);
    } catch (err: any) {
      setBackupStatus(err?.message || 'Could not create a backup.');
    }
    setTimeout(() => setBackupStatus(''), 5000);
  };

  const handleExport = async () => {
    setBackupStatus('Preparing export…');
    try {
      const blob = await authApi.adminExport();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `trevori-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setBackupStatus('Export downloaded.');
    } catch (err: any) {
      setBackupStatus(err?.message || 'Could not export data.');
    }
    setTimeout(() => setBackupStatus(''), 5000);
  };

  const revenueSeries = useMemo(() => stats?.daily || [], [stats]);

  /* ------------------------------ Gate ------------------------------ */

  if (authState === 'checking') {
    return (
      <div className="min-h-screen bg-[#111111] text-white flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-[#B9AA96]" />
      </div>
    );
  }

  if (authState === 'out') {
    return (
      <div className="min-h-screen bg-[#111111] text-[#F4F1EA] flex flex-col justify-center items-center p-6 selection:bg-[#DDD8CE] selection:text-[#171717]">
        <div className="w-full max-w-md bg-[#181818] border border-white/10 p-8 sm:p-10 shadow-2xl">
          <div className="text-center space-y-2 mb-8">
            <div className="w-12 h-12 mx-auto rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-[#B9AA96] mb-3">
              <KeyRound className="w-6 h-6" />
            </div>
            <h1 className="font-serif text-2xl sm:text-3xl tracking-wider text-white">TREVORI ATELIER</h1>
            <p className="text-[11px] uppercase tracking-[0.25em] text-[#B9AA96] font-medium">
              Owner Admin Portal
            </p>
            <p className="text-xs text-white/50 font-light mt-1">
              Restricted management gateway. Accessible only to the store owner.
            </p>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-[10px] uppercase tracking-widest text-white/70 mb-1.5 font-medium">
                Owner email
              </label>
              <input
                type="email"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                className="w-full px-3.5 py-3 bg-[#111111] border border-white/20 text-white text-xs rounded focus:outline-none focus:border-[#B9AA96]"
                placeholder="owner@yourdomain.com"
                autoComplete="username"
                required
              />
            </div>

            <div>
              <label className="block text-[10px] uppercase tracking-widest text-white/70 mb-1.5 font-medium">
                Password
              </label>
              <input
                type="password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                className="w-full px-3.5 py-3 bg-[#111111] border border-white/20 text-white text-xs rounded focus:outline-none focus:border-[#B9AA96]"
                placeholder="Enter owner password"
                autoComplete="current-password"
                required
              />
            </div>

            {authError && (
              <div className="p-3 bg-red-950/40 border border-red-800/60 text-red-300 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{authError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={authLoading}
              className="w-full py-3.5 bg-white text-black hover:bg-neutral-200 transition-colors text-xs uppercase tracking-[0.2em] font-bold flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer shadow-md"
            >
              {authLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
              <span>{authLoading ? 'Verifying…' : 'Unlock admin controls'}</span>
            </button>
          </form>

          <p className="mt-5 text-[10px] text-white/35 leading-relaxed text-center">
            Credentials are verified on the server against ADMIN_EMAIL / ADMIN_PASSWORD. There is no
            client-side bypass.
          </p>

          <div className="mt-6 text-center">
            <Link
              to="/"
              className="text-[10px] uppercase tracking-widest text-white/40 hover:text-white/80 transition-colors"
            >
              ← Return to customer storefront
            </Link>
          </div>
        </div>
      </div>
    );
  }

  /* --------------------------- Console ----------------------------- */

  const summary = stats?.summary;

  const tabs: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: 'Overview', icon: <ShieldCheck className="w-3.5 h-3.5" /> },
    { id: 'orders', label: `Orders (${orders.length})`, icon: <Truck className="w-3.5 h-3.5" /> },
    { id: 'customers', label: `Customers (${customers.length})`, icon: <Users className="w-3.5 h-3.5" /> },
    { id: 'catalog', label: `Catalog (${products.length})`, icon: <Package className="w-3.5 h-3.5" /> },
    { id: 'printrove', label: 'Printrove', icon: <Palette className="w-3.5 h-3.5" /> },
    { id: 'settings', label: 'Data & settings', icon: <Settings className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="min-h-screen bg-[#F4F1EA] text-[#171717] font-sans pb-20">
      <header className="bg-[#171717] text-white border-b border-[#333333] sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-6 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="font-serif text-xl tracking-wider text-white">TREVORI</h1>
            <span className="px-2.5 py-0.5 bg-white/10 text-[#B9AA96] text-[10px] uppercase tracking-widest font-mono border border-white/20 rounded">
              Owner console
            </span>
            <span className="flex items-center gap-1 text-[10px] text-emerald-400 font-mono">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              <span>{adminEmail}</span>
            </span>
          </div>

          <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end">
            <Link
              to="/"
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white text-xs uppercase tracking-wider font-medium flex items-center gap-1.5 border border-white/20 transition-colors rounded"
            >
              <span>Storefront</span>
              <ExternalLink className="w-3 h-3" />
            </Link>

            <button
              onClick={handleLogout}
              className="px-3 py-1.5 bg-red-950/60 hover:bg-red-900 border border-red-700/60 text-red-200 text-xs uppercase tracking-wider font-medium flex items-center gap-1.5 transition-colors cursor-pointer rounded"
            >
              <LogOut className="w-3 h-3" />
              <span>Lock</span>
            </button>
          </div>
        </div>

        <div className="max-w-7xl mx-auto px-6 flex items-center gap-1 overflow-x-auto border-t border-white/10">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-4 py-3 text-xs uppercase tracking-wider font-semibold border-b-2 transition-all flex items-center gap-2 whitespace-nowrap cursor-pointer ${
                activeTab === tab.id
                  ? 'border-white text-white bg-white/5'
                  : 'border-transparent text-white/60 hover:text-white'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-8">
        {/* OVERVIEW */}
        {activeTab === 'overview' && (
          <div className="space-y-6 animate-fade-in-subtle">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                {
                  label: 'Gross revenue',
                  value: formatINR(summary?.revenue_inr || 0),
                  note: 'Paid & fulfilled orders',
                },
                {
                  label: 'Total orders',
                  value: String(summary?.total_orders || 0),
                  note: `${summary?.pending_orders || 0} awaiting payment`,
                },
                {
                  label: 'Customers',
                  value: String(stats?.customers || 0),
                  note: 'Registered accounts',
                },
                {
                  label: 'Delivered',
                  value: String(summary?.delivered_orders || 0),
                  note: `${summary?.cancelled_orders || 0} cancelled`,
                },
              ].map((card) => (
                <div key={card.label} className="bg-white border border-[#DDD8CE] p-6 space-y-1 shadow-sm">
                  <span className="text-[10px] uppercase tracking-widest text-[#706B64] font-medium">
                    {card.label}
                  </span>
                  <div className="font-serif text-3xl font-bold text-[#171717]">
                    {statsLoading ? '—' : card.value}
                  </div>
                  <span className="text-[11px] text-[#706B64]">{card.note}</span>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="lg:col-span-2 bg-white border border-[#DDD8CE] p-6 shadow-sm space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="font-serif text-lg text-[#171717]">Last 7 days</h2>
                    <p className="text-xs text-[#706B64]">Revenue from paid orders.</p>
                  </div>
                  <button
                    onClick={loadStats}
                    className="text-[11px] uppercase tracking-wider text-[#706B64] hover:text-[#171717] flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" /> Refresh
                  </button>
                </div>

                <div className="flex items-end gap-2 h-40">
                  {revenueSeries.length === 0 && (
                    <span className="text-xs text-[#706B64]">No order data yet.</span>
                  )}
                  {revenueSeries.map((day) => {
                    const max = Math.max(...revenueSeries.map((entry) => entry.revenue_inr), 1);
                    const height = Math.max(4, Math.round((day.revenue_inr / max) * 100));
                    return (
                      <div key={day.date} className="flex-1 flex flex-col items-center justify-end gap-1">
                        <span className="text-[9px] font-mono text-[#706B64]">
                          {day.revenue_inr > 0 ? formatINR(day.revenue_inr) : ''}
                        </span>
                        <div
                          className="w-full bg-[#171717]"
                          style={{ height: `${height}%` }}
                          title={`${day.date}: ${formatINR(day.revenue_inr)} · ${day.orders} orders`}
                        />
                        <span className="text-[9px] text-[#8C867D]">{day.date.slice(5)}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="bg-white border border-[#DDD8CE] p-6 shadow-sm space-y-3">
                <h2 className="font-serif text-lg text-[#171717]">Recent orders</h2>
                {stats?.recentOrders?.length ? (
                  stats.recentOrders.map((order) => (
                    <button
                      key={order.id}
                      onClick={() => setActiveTab('orders')}
                      className="w-full text-left border-b border-[#DDD8CE]/60 pb-2 last:border-0"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-[#171717]">{order.id}</span>
                        <span className="text-[11px] font-semibold">{formatINR(order.totalINR)}</span>
                      </div>
                      <span className="text-[10px] text-[#706B64]">
                        {order.customerEmail || 'Guest'} · {STATUS_LABELS[order.status] || order.status}
                      </span>
                    </button>
                  ))
                ) : (
                  <p className="text-xs text-[#706B64]">Orders will appear here after checkout.</p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ORDERS */}
        {activeTab === 'orders' && (
          <div className="space-y-5 animate-fade-in-subtle">
            <div className="bg-white border border-[#DDD8CE] p-5 shadow-sm flex flex-col md:flex-row md:items-end gap-3">
              <label className="flex-1 text-[10px] uppercase tracking-widest text-[#706B64] font-semibold">
                Search
                <div className="relative mt-1">
                  <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-[#8C867D]" />
                  <input
                    value={orderQuery}
                    onChange={(e) => setOrderQuery(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && loadOrders()}
                    placeholder="Order id, customer name or email"
                    className="w-full pl-9 pr-3 py-2 border border-[#DDD8CE] bg-[#FAF8F5] text-xs font-normal normal-case tracking-normal"
                  />
                </div>
              </label>

              <label className="text-[10px] uppercase tracking-widest text-[#706B64] font-semibold">
                Status
                <select
                  value={orderStatus}
                  onChange={(e) => {
                    setOrderStatus(e.target.value);
                    loadOrders(orderQuery, e.target.value);
                  }}
                  className="mt-1 block w-full md:w-48 px-3 py-2 border border-[#DDD8CE] bg-[#FAF8F5] text-xs font-normal normal-case tracking-normal"
                >
                  <option value="">All statuses</option>
                  {ORDER_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {STATUS_LABELS[status]}
                    </option>
                  ))}
                </select>
              </label>

              <button
                onClick={() => loadOrders()}
                disabled={ordersLoading}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-[#171717] text-white text-[11px] uppercase tracking-wider font-semibold hover:bg-[#333333] disabled:opacity-50 cursor-pointer"
              >
                {ordersLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                <span>Refresh</span>
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {Object.entries(statusCounts).map(([status, count]) => (
                <button
                  key={status}
                  onClick={() => {
                    setOrderStatus(status);
                    loadOrders(orderQuery, status);
                  }}
                  className={`px-3 py-1.5 border text-[10px] uppercase tracking-wider font-semibold ${
                    STATUS_STYLES[status] || 'bg-white text-[#171717] border-[#DDD8CE]'
                  }`}
                >
                  {STATUS_LABELS[status] || status}: {count}
                </button>
              ))}
            </div>

            {ordersError && (
              <div className="flex items-center gap-2 text-xs text-red-700 bg-red-50 border border-red-200 px-4 py-3">
                <AlertCircle className="w-4 h-4" /> {ordersError}
              </div>
            )}

            {ordersLoading && orders.length === 0 ? (
              <div className="py-16 text-center text-xs text-[#706B64]">
                <Loader2 className="w-5 h-5 mx-auto animate-spin mb-2" /> Loading orders…
              </div>
            ) : orders.length === 0 ? (
              <div className="bg-white border border-dashed border-[#DDD8CE] p-10 text-center">
                <ShoppingBag className="w-8 h-8 mx-auto text-[#B9AA96] mb-3" />
                <h3 className="font-serif text-xl text-[#171717]">No orders yet</h3>
                <p className="text-xs text-[#706B64] mt-1">
                  Every Razorpay checkout creates a row here automatically — pending, paid and fulfilled.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {orders.map((order) => (
                  <OrderCard
                    key={order.id}
                    order={order}
                    onSave={handleSaveOrder}
                    onPrintroveSubmit={handlePrintroveOrderSubmit}
                    onPrintroveSync={handlePrintroveOrderSync}
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* CUSTOMERS */}
        {activeTab === 'customers' && (
          <div className="bg-white border border-[#DDD8CE] p-6 sm:p-8 space-y-5 shadow-sm animate-fade-in-subtle">
            <div className="flex items-center justify-between pb-4 border-b border-[#DDD8CE]">
              <div>
                <h2 className="font-serif text-2xl text-[#171717]">Registered customers</h2>
                <p className="text-xs text-[#706B64] font-light">
                  Accounts stored in Postgres. Passwords are scrypt hashes and never leave the server.
                </p>
              </div>
              <button
                onClick={loadCustomers}
                className="text-[11px] uppercase tracking-wider text-[#706B64] hover:text-[#171717] flex items-center gap-1"
              >
                <RefreshCw className="w-3 h-3" /> Refresh
              </button>
            </div>

            {customersLoading ? (
              <div className="py-12 text-center text-xs text-[#706B64]">
                <Loader2 className="w-5 h-5 mx-auto animate-spin mb-2" /> Loading customers…
              </div>
            ) : customers.length === 0 ? (
              <p className="text-xs text-[#706B64]">No registered accounts yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#DDD8CE] text-[10px] uppercase tracking-wider text-[#706B64]">
                      <th className="py-3 px-2">Customer</th>
                      <th className="py-3 px-2">Contact</th>
                      <th className="py-3 px-2">Tier</th>
                      <th className="py-3 px-2">Credits</th>
                      <th className="py-3 px-2">Joined</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DDD8CE]/60">
                    {customers.map((customer) => (
                      <tr key={customer.id} className="hover:bg-[#FAF8F5]">
                        <td className="py-3 px-2 font-medium">
                          {customer.name}
                          <span className="block text-[10px] text-[#8C867D] font-mono">
                            {customer.authProvider}
                          </span>
                        </td>
                        <td className="py-3 px-2 text-[#706B64]">
                          <span className="block break-all">{customer.email}</span>
                          <span className="block">{customer.phone || '—'}</span>
                        </td>
                        <td className="py-3 px-2">{customer.tier}</td>
                        <td className="py-3 px-2 font-mono">{formatINR(customer.creditsINR)}</td>
                        <td className="py-3 px-2 text-[#706B64]">{formatDate(customer.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* CATALOG */}
        {activeTab === 'catalog' && (
          <div className="bg-white border border-[#DDD8CE] p-6 sm:p-8 space-y-6 shadow-sm animate-fade-in-subtle">
            <div className="flex items-center justify-between pb-4 border-b border-[#DDD8CE]">
              <div>
                <h2 className="font-serif text-2xl text-[#171717]">Catalog &amp; pricing</h2>
                <p className="text-xs text-[#706B64] font-light">
                  Live garments from Shopify and Printrove. Prices are read-only here.
                </p>
              </div>
              <span className="text-xs font-mono font-bold bg-[#F4F1EA] px-3 py-1.5 border border-[#DDD8CE]">
                {products.length} garments
              </span>
            </div>

            {products.length === 0 ? (
              <p className="text-xs text-[#706B64]">
                No products loaded. Check the Shopify and Printrove environment variables.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#DDD8CE] text-[10px] uppercase tracking-wider text-[#706B64]">
                      <th className="py-3 px-2">Garment</th>
                      <th className="py-3 px-2">Source</th>
                      <th className="py-3 px-2">Category</th>
                      <th className="py-3 px-2">Price</th>
                      <th className="py-3 px-2">Variants</th>
                      <th className="py-3 px-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DDD8CE]/60">
                    {products.map((product) => (
                      <tr key={product.id} className="hover:bg-[#FAF8F5]">
                        <td className="py-3 px-2 font-medium flex items-center gap-2">
                          <img
                            src={product.images.primary}
                            alt={product.name}
                            className="w-8 h-10 object-contain bg-white border border-[#DDD8CE]"
                          />
                          <span>{product.name}</span>
                        </td>
                        <td className="py-3 px-2 font-mono text-[11px] text-[#706B64]">
                          {product.id.startsWith('printrove-') ? 'Printrove' : 'Shopify'}
                        </td>
                        <td className="py-3 px-2 text-[#706B64]">{product.category}</td>
                        <td className="py-3 px-2 font-bold">{formatPrice(product.priceINR)}</td>
                        <td className="py-3 px-2 text-[#706B64]">
                          {product.colors?.length || 1} colors · {product.sizes?.length || 1} sizes
                        </td>
                        <td className="py-3 px-2 text-right">
                          <Link
                            to={getProductRoutePath(product)}
                            target="_blank"
                            className="text-[#171717] underline hover:text-[#B9AA96] font-medium"
                          >
                            Inspect ↗
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* PRINTROVE */}
        {activeTab === 'printrove' && (
          <div className="space-y-6 animate-fade-in-subtle">
            <div className="bg-white border border-[#DDD8CE] p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6 shadow-sm">
              <div>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-semibold tracking-wider uppercase border ${
                    printroveOverview?.connected
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                      : 'bg-amber-50 text-amber-800 border-amber-300'
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      printroveOverview?.connected ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'
                    }`}
                  />
                  {printroveOverview?.connected ? 'Printrove API Connected' : 'Printrove connection'}
                </span>
                <h2 className="font-serif text-2xl sm:text-3xl text-[#171717] mt-2">
                  On-demand manufacturing &amp; order sync
                </h2>
                <p className="text-xs text-[#706B64] font-light mt-1 max-w-2xl">
                  Product catalog synchronization is separate from order tracking and Shopify publishing.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 shrink-0">
                <button
                  onClick={handlePushToShopify}
                  disabled={shopifyPushLoading || isSyncingPrintrove}
                  className="inline-flex items-center gap-2 px-5 py-3.5 bg-white border border-[#171717] text-[#171717] hover:bg-[#F4F1EA] text-xs uppercase tracking-widest font-semibold transition-all disabled:opacity-60 cursor-pointer"
                >
                  {shopifyPushLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ExternalLink className="w-4 h-4" />}
                  <span>{shopifyPushLoading ? 'Syncing Shopify…' : 'Sync to Shopify'}</span>
                </button>

                <button
                  onClick={handleSync}
                  disabled={isSyncingPrintrove}
                  className="inline-flex items-center gap-2 px-6 py-3.5 bg-[#171717] text-white hover:bg-[#333333] text-xs uppercase tracking-widest font-semibold transition-all disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${isSyncingPrintrove ? 'animate-spin' : ''}`} />
                  <span>{isSyncingPrintrove ? 'Syncing…' : 'Sync now'}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 xl:grid-cols-5 gap-3">
              {[
                [
                  'Last successful sync',
                  printroveOverview?.lastSuccessfulProductSyncAt
                    ? formatDate(printroveOverview.lastSuccessfulProductSyncAt)
                    : 'Not yet recorded',
                ],
                ['Sync status', printroveOverview?.lastProductSync?.status || 'No sync yet'],
                ['Products synced', printroveOverview?.lastProductSync?.summary?.productsCount ?? '—'],
                ['New / updated', printroveOverview?.lastProductSync
                  ? `${printroveOverview.lastProductSync.summary?.newProductsCount ?? 0} / ${printroveOverview.lastProductSync.summary?.updatedProductsCount ?? 0}`
                  : '—'],
                ['Unavailable / archived', printroveOverview?.lastProductSync
                  ? `${printroveOverview.lastProductSync.summary?.unavailableProductsCount ?? 0} / ${printroveOverview.lastProductSync.summary?.archivedProductsCount ?? 0}`
                  : '—'],
              ].map(([label, value]) => (
                <div key={label} className="bg-white border border-[#DDD8CE] p-4">
                  <div className="text-[9px] uppercase tracking-widest text-[#706B64]">{label}</div>
                  <div className="mt-1 text-sm font-medium text-[#171717]">{value}</div>
                </div>
              ))}
            </div>

            {printroveOverview?.lastProductSync?.status === 'failed' && printroveOverview.lastProductSync.error && (
              <div role="alert" className="flex items-start gap-2 border border-red-200 bg-red-50 p-4 text-sm text-red-900">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>Latest catalog sync failed: {printroveOverview.lastProductSync.error}</span>
              </div>
            )}

            {syncStatus && (
              <div className="p-4 bg-[#171717] text-white text-xs font-mono flex items-center justify-between gap-4">
                <span>{syncStatus}</span>
                <button onClick={() => setSyncStatus('')} className="text-white/60 hover:text-white">
                  ✕
                </button>
              </div>
            )}

            {/* Live Merchant Diagnostics */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="bg-white border border-[#DDD8CE] p-5 space-y-1">
                <span className="text-[10px] uppercase tracking-widest text-[#706B64]">Merchant Account</span>
                <div className="font-serif text-xl text-[#171717]">
                  {overviewLoading ? '—' : printroveOverview?.profile?.company_name || 'Not connected'}
                </div>
                <span className="text-[11px] font-mono text-[#706B64]">
                  ID: {printroveOverview?.merchantId || '—'} · {printroveOverview?.profile?.plan_type || 'standard'}
                </span>
              </div>

              <div className="bg-white border border-[#DDD8CE] p-5 space-y-1">
                <span className="text-[10px] uppercase tracking-widest text-[#706B64]">Printrove Wallet</span>
                <div className="font-serif text-xl text-[#171717]">
                  {overviewLoading
                    ? '—'
                    : printroveOverview?.credits
                    ? `₹${printroveOverview.credits.balance}`
                    : '—'}
                </div>
                <span className="text-[11px] text-[#706B64]">
                  {printroveOverview?.credits?.account_type || 'basic'} account · COD{' '}
                  {printroveOverview?.profile?.cod_enabled ? 'enabled' : 'disabled'}
                </span>
              </div>

              <div className="bg-white border border-[#DDD8CE] p-5 space-y-1">
                <span className="text-[10px] uppercase tracking-widest text-[#706B64]">Auth &amp; Webhooks</span>
                <div className="font-serif text-xl text-[#171717]">
                  {printroveOverview?.hasRefreshToken ? 'Auto-Refresh Ready' : 'Static Token'}
                </div>
                <span className="text-[11px] text-[#706B64]">
                  Webhook secret: {printroveOverview?.webhookConfigured ? 'Configured' : 'Not set (using polling)'}
                </span>
              </div>

              <div className="bg-white border border-[#DDD8CE] p-5 space-y-1">
                <span className="text-[10px] uppercase tracking-widest text-[#706B64]">Shopify Store Bridge</span>
                <div className="font-serif text-xl text-[#171717]">
                  {printroveOverview?.stores?.some((s) => s.platform === 'shopify' && s.can_push)
                    ? 'Store Connect Active'
                    : printroveOverview?.shopifyAdminConfigured
                    ? 'Admin API Ready'
                    : 'Action Required'}
                </div>
                <span className="text-[11px] text-[#706B64]">
                  {printroveOverview?.stores?.length
                    ? `${printroveOverview.stores[0].platform} (${printroveOverview.stores[0].connection_status})`
                    : 'Connect Shopify in Printrove or set SHOPIFY_ADMIN_TOKEN'}
                </span>
              </div>
            </div>

            {printroveOverview?.recentLogs && printroveOverview.recentLogs.length > 0 && (
              <div className="bg-white border border-[#DDD8CE] p-6 space-y-3 shadow-sm">
                <div className="flex items-center justify-between pb-2 border-b border-[#DDD8CE]">
                  <h3 className="font-serif text-lg text-[#171717]">Recent synchronization activity</h3>
                  <button
                    onClick={loadPrintroveOverview}
                    className="text-[11px] uppercase tracking-wider text-[#706B64] hover:text-[#171717] flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" /> Refresh
                  </button>
                </div>
                <div className="space-y-2 max-h-56 overflow-y-auto">
                  {printroveOverview.recentLogs.map((log) => (
                    <div
                      key={log.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] bg-[#FAF8F5] border border-[#DDD8CE] px-3 py-2"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className={`px-2 py-0.5 font-mono uppercase text-[9px] border ${
                            log.status === 'success'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {log.sync_type} · {log.status}
                        </span>
                        <span className="text-[#171717]">
                          {log.error_message ||
                            (log.summary?.productsCount !== undefined
                              ? `${log.summary.productsCount} products`
                              : log.summary?.orderId
                              ? `Order ${log.summary.orderId}`
                              : 'Completed')}
                        </span>
                      </div>
                      <span className="text-[#706B64] font-mono">{formatDate(log.created_at)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="bg-white border border-[#DDD8CE] p-6 sm:p-8 space-y-4 shadow-sm">
              <div className="flex items-center justify-between pb-3 border-b border-[#DDD8CE]">
                <div>
                  <h3 className="font-serif text-lg text-[#171717]">Artwork library</h3>
                  <p className="text-xs text-[#706B64] font-light">
                    Designs uploaded to Printrove.
                  </p>
                </div>
                <span className="text-xs font-mono font-semibold bg-[#F4F1EA] px-2.5 py-1 border border-[#DDD8CE]">
                  {designs.length} active
                </span>
              </div>

              {designsLoading ? (
                <div className="py-12 text-center text-xs text-[#706B64]">
                  <Loader2 className="w-5 h-5 mx-auto animate-spin mb-2" /> Loading artwork…
                </div>
              ) : designs.length > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                  {designs.map((design: any, index: number) => (
                    <div key={index} className="border border-[#DDD8CE] bg-[#FAF8F5] p-2 space-y-2">
                      <div className="aspect-square bg-white border border-[#DDD8CE]/60 overflow-hidden flex items-center justify-center p-2">
                        <img
                          src={design.thumbnail || design.preview || design.image || design.url}
                          alt={design.name || `Design ${index + 1}`}
                          className="w-full h-full object-contain"
                        />
                      </div>
                      <div className="text-[11px] truncate font-medium" title={design.name}>
                        {design.name || `Graphic drop #${index + 1}`}
                      </div>
                      <div className="text-[9px] text-[#706B64] font-mono">
                        ID: {design.id || design.design_id || 'Active'}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-8 text-center bg-[#FAF8F5] border border-dashed border-[#DDD8CE]">
                  <Layers className="w-7 h-7 mx-auto text-[#B9AA96] mb-2" />
                  <p className="text-xs text-[#706B64]">
                    No separate artwork returned yet. Synced garments still appear in the catalog.
                  </p>
                  <button
                    onClick={loadDesigns}
                    className="mt-3 px-4 py-2 bg-[#171717] text-white text-xs uppercase tracking-wider font-medium cursor-pointer"
                  >
                    Refresh artwork
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* DATA & SETTINGS */}
        {activeTab === 'settings' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 animate-fade-in-subtle">
            <div className="bg-white border border-[#DDD8CE] p-6 sm:p-8 space-y-5 shadow-sm">
              <div>
                <h2 className="font-serif text-2xl text-[#171717]">Store configuration</h2>
                <p className="text-xs text-[#706B64] font-light mt-1">
                  Secrets are configured in the hosting environment, never in this page or the repo.
                </p>
              </div>

              <div className="space-y-3 text-xs">
                <div>
                  <label className="block text-[10px] uppercase tracking-widest text-[#706B64] mb-1 font-semibold">
                    Support email
                  </label>
                  <input
                    type="email"
                    defaultValue="trevorishopping@gmail.com"
                    className="w-full px-3.5 py-2.5 border border-[#DDD8CE] bg-[#FAF8F5] font-mono text-xs"
                    readOnly
                  />
                </div>

                <div>
                  <label className="block text-[10px] uppercase tracking-widest text-[#706B64] mb-1 font-semibold">
                    Owner login email
                  </label>
                  <input
                    type="email"
                    value={adminEmail}
                    className="w-full px-3.5 py-2.5 border border-[#DDD8CE] bg-[#FAF8F5] font-mono text-xs"
                    readOnly
                  />
                </div>

                <div className="p-4 bg-[#FAF8F5] border border-[#DDD8CE] space-y-1">
                  <span className="flex items-center gap-1.5 font-semibold text-emerald-800">
                    <ShieldCheck className="w-3.5 h-3.5" /> Server-side security active
                  </span>
                  <span className="text-[#706B64] block leading-relaxed">
                    scrypt password hashing · HttpOnly SameSite=Strict sessions · database rate
                    limiting · owner-only admin routes.
                  </span>
                </div>
              </div>
            </div>

            <div className="bg-white border border-[#DDD8CE] p-6 sm:p-8 space-y-5 shadow-sm">
              <div>
                <h2 className="font-serif text-2xl text-[#171717]">Backups &amp; export</h2>
                <p className="text-xs text-[#706B64] font-light mt-1">
                  Snapshots are stored in Postgres (latest 14 kept). Download a JSON export any time.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  onClick={handleCreateBackup}
                  className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#171717] text-white text-[11px] uppercase tracking-wider font-semibold hover:bg-[#333333] cursor-pointer"
                >
                  <Database className="w-3.5 h-3.5" /> Create snapshot
                </button>
                <button
                  onClick={handleExport}
                  className="inline-flex items-center gap-2 px-4 py-2.5 bg-white border border-[#DDD8CE] text-[11px] uppercase tracking-wider font-semibold hover:border-[#171717] cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> Export JSON
                </button>
              </div>

              {backupStatus && (
                <div className="text-[11px] text-[#171717] bg-[#FAF8F5] border border-[#DDD8CE] px-3 py-2">
                  {backupStatus}
                </div>
              )}

              <div className="space-y-2">
                {backupsLoading ? (
                  <div className="py-6 text-center text-xs text-[#706B64]">
                    <Loader2 className="w-4 h-4 mx-auto animate-spin" />
                  </div>
                ) : backups.length === 0 ? (
                  <p className="text-xs text-[#706B64]">No snapshots yet.</p>
                ) : (
                  backups.map((backup) => (
                    <div
                      key={backup.id}
                      className="flex items-center justify-between gap-3 border border-[#DDD8CE] bg-[#FAF8F5] px-3 py-2 text-[11px]"
                    >
                      <div>
                        <span className="font-mono block text-[#171717]">{backup.id}</span>
                        <span className="text-[#706B64]">{formatDate(backup.createdAt)}</span>
                      </div>
                      <div className="text-right text-[#706B64]">
                        {backup.counts
                          ? `${backup.counts.users} users · ${backup.counts.orders} orders`
                          : `${Math.round((backup.sizeBytes || 0) / 1024)} KB`}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <p className="text-[10px] text-[#8C867D] leading-relaxed">
                For off-site recovery, enable point-in-time restore in Neon/Supabase and set the
                DATABASE_URL secret for the scheduled pg_dump workflow.
              </p>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
