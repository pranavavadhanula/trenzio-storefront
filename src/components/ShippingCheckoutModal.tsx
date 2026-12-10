import React, { useEffect, useState } from 'react';
import { X, Truck, MapPin, Loader2, ShieldCheck, CheckCircle2, AlertCircle } from 'lucide-react';
import { ShippingDetails } from '../services/razorpay';
import { checkPrintroveServiceability, lookupPrintrovePincode, PrintroveCourierOption } from '../services/printrove';

const STORAGE_KEY = 'trevori_shipping_details';

interface ShippingCheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (shippingDetails: ShippingDetails) => Promise<void> | void;
  totalLabel: string;
  itemCount: number;
  initialUser?: { name?: string; email?: string; phone?: string } | null;
  isSubmitting?: boolean;
  externalError?: string | null;
}

function loadSavedShipping(): Partial<ShippingDetails> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const saved = raw ? JSON.parse(raw) : {};
    if (raw) localStorage.setItem(STORAGE_KEY, JSON.stringify({ pincode: String(saved.pincode || ''), country: String(saved.country || 'India') }));
    // Persist only non-identifying delivery helpers; names, contact details and
    // street addresses are deliberately kept in component memory only.
    return { pincode: String(saved.pincode || ''), country: String(saved.country || 'India') };
  } catch {
    return {};
  }
}

export const ShippingCheckoutModal: React.FC<ShippingCheckoutModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  totalLabel,
  itemCount,
  initialUser,
  isSubmitting = false,
  externalError = null,
}) => {
  const [form, setForm] = useState<ShippingDetails>(() => {
    const saved = loadSavedShipping();
    return {
      name: saved.name || initialUser?.name || '',
      email: saved.email || initialUser?.email || '',
      phone: saved.phone || initialUser?.phone || '',
      address1: saved.address1 || '',
      address2: saved.address2 || '',
      city: saved.city || '',
      state: saved.state || '',
      pincode: saved.pincode || '',
      country: saved.country || 'India',
    };
  });

  const [validationError, setValidationError] = useState<string | null>(null);
  const [pincodeLoading, setPincodeLoading] = useState(false);
  const [couriers, setCouriers] = useState<PrintroveCourierOption[]>([]);
  const [serviceabilityChecked, setServiceabilityChecked] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setValidationError(null);
    setForm((prev) => ({
      ...prev,
      name: prev.name || initialUser?.name || '',
      email: prev.email || initialUser?.email || '',
      phone: prev.phone || initialUser?.phone || '',
    }));
  }, [isOpen, initialUser?.name, initialUser?.email, initialUser?.phone]);

  useEffect(() => {
    if (!isOpen) return;
    const cleanPin = form.pincode.replace(/\D/g, '');
    if (cleanPin.length !== 6) {
      setCouriers([]);
      setServiceabilityChecked(false);
      return;
    }

    let cancelled = false;
    setPincodeLoading(true);
    Promise.all([
      lookupPrintrovePincode(cleanPin),
      checkPrintroveServiceability({ pincode: cleanPin, country: form.country || 'India' }),
    ])
      .then(([pinData, courierList]) => {
        if (cancelled) return;
        if (pinData) {
          setForm((prev) => ({
            ...prev,
            city: pinData.city || prev.city,
            state: pinData.state || prev.state,
            country: pinData.country || prev.country || 'India',
          }));
        }
        setCouriers(courierList);
        setServiceabilityChecked(true);
      })
      .finally(() => {
        if (!cancelled) setPincodeLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, form.pincode, form.country]);

  if (!isOpen) return null;

  const fastestCourier = couriers.length
    ? [...couriers].sort((a, b) => (a.estimatedDeliveryDays || 99) - (b.estimatedDeliveryDays || 99))[0]
    : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    const name = form.name.trim();
    const email = form.email.trim();
    const phoneDigits = form.phone.replace(/\D/g, '');
    const address1 = form.address1.trim();
    const city = form.city.trim();
    const state = form.state.trim();
    const pincode = form.pincode.replace(/\D/g, '').slice(0, 6);

    if (name.length < 3) {
      setValidationError('Please enter your full name (at least 3 characters).');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setValidationError('Please enter a valid email address for order confirmation.');
      return;
    }
    if (phoneDigits.length < 10) {
      setValidationError('Please enter a valid 10-digit mobile number for courier delivery.');
      return;
    }
    if (address1.length < 5) {
      setValidationError('Please enter your complete street/house address.');
      return;
    }
    if (pincode.length !== 6) {
      setValidationError('Please enter a valid 6-digit Indian PIN code.');
      return;
    }
    if (!city || !state) {
      setValidationError('Please enter your city and state.');
      return;
    }

    const cleanDetails: ShippingDetails = {
      name,
      email,
      phone: phoneDigits.slice(-10),
      address1,
      address2: form.address2?.trim() || '',
      city,
      state,
      pincode,
      country: form.country.trim() || 'India',
    };

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ pincode: cleanDetails.pincode, country: cleanDetails.country }));
    } catch {
      /* ignore storage errors */
    }

    await onConfirm(cleanDetails);
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm font-sans">
      <div className="w-full max-w-lg bg-[#FAF8F5] border border-[#DDD8CE] shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-6 py-4 bg-white border-b border-[#DDD8CE] flex items-center justify-between">
          <div>
            <span className="text-[10px] uppercase tracking-[0.25em] text-[#B9AA96] font-semibold block">
              Step 1 of 2 · Dispatch Details
            </span>
            <h2 className="font-serif text-2xl text-[#171717]">Delivery Address</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="w-8 h-8 rounded-full border border-[#DDD8CE] flex items-center justify-center text-[#171717] hover:bg-[#171717] hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4 overflow-y-auto">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-[10px] uppercase tracking-wider text-[#706B64] font-semibold block">
              Full Name *
              <input
                type="text"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Asha Rao"
                required
                className="mt-1 w-full px-3 py-2.5 bg-white border border-[#DDD8CE] text-xs text-[#171717] font-normal focus:outline-none focus:border-[#171717]"
              />
            </label>

            <label className="text-[10px] uppercase tracking-wider text-[#706B64] font-semibold block">
              Mobile Number *
              <input
                type="tel"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="9876543210"
                required
                className="mt-1 w-full px-3 py-2.5 bg-white border border-[#DDD8CE] text-xs text-[#171717] font-normal focus:outline-none focus:border-[#171717]"
              />
            </label>
          </div>

          <label className="text-[10px] uppercase tracking-wider text-[#706B64] font-semibold block">
            Email for Order & Tracking Updates *
            <input
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              placeholder="you@example.com"
              required
              className="mt-1 w-full px-3 py-2.5 bg-white border border-[#DDD8CE] text-xs text-[#171717] font-normal focus:outline-none focus:border-[#171717]"
            />
          </label>

          <label className="text-[10px] uppercase tracking-wider text-[#706B64] font-semibold block">
            House / Flat / Street Address *
            <input
              type="text"
              value={form.address1}
              onChange={(e) => setForm({ ...form, address1: e.target.value })}
              placeholder="Flat 402, Skyline Residency, MG Road"
              required
              className="mt-1 w-full px-3 py-2.5 bg-white border border-[#DDD8CE] text-xs text-[#171717] font-normal focus:outline-none focus:border-[#171717]"
            />
          </label>

          <label className="text-[10px] uppercase tracking-wider text-[#706B64] font-semibold block">
            Landmark / Area (Optional)
            <input
              type="text"
              value={form.address2}
              onChange={(e) => setForm({ ...form, address2: e.target.value })}
              placeholder="Near Indiranagar Metro"
              className="mt-1 w-full px-3 py-2.5 bg-white border border-[#DDD8CE] text-xs text-[#171717] font-normal focus:outline-none focus:border-[#171717]"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="text-[10px] uppercase tracking-wider text-[#706B64] font-semibold block">
              PIN Code *
              <div className="relative mt-1">
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={form.pincode}
                  onChange={(e) =>
                    setForm({ ...form, pincode: e.target.value.replace(/\D/g, '').slice(0, 6) })
                  }
                  placeholder="560001"
                  required
                  className="w-full px-3 py-2.5 bg-white border border-[#DDD8CE] text-xs text-[#171717] font-mono font-normal focus:outline-none focus:border-[#171717]"
                />
                {pincodeLoading && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#706B64] absolute right-2.5 top-1/2 -translate-y-1/2" />
                )}
              </div>
            </label>

            <label className="text-[10px] uppercase tracking-wider text-[#706B64] font-semibold block">
              City *
              <input
                type="text"
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                placeholder="Bengaluru"
                required
                className="mt-1 w-full px-3 py-2.5 bg-white border border-[#DDD8CE] text-xs text-[#171717] font-normal focus:outline-none focus:border-[#171717]"
              />
            </label>

            <label className="text-[10px] uppercase tracking-wider text-[#706B64] font-semibold block">
              State *
              <input
                type="text"
                value={form.state}
                onChange={(e) => setForm({ ...form, state: e.target.value })}
                placeholder="Karnataka"
                required
                className="mt-1 w-full px-3 py-2.5 bg-white border border-[#DDD8CE] text-xs text-[#171717] font-normal focus:outline-none focus:border-[#171717]"
              />
            </label>
          </div>

          {serviceabilityChecked && (
            <div
              className={`p-3 border text-xs flex items-center gap-2 ${
                couriers.length > 0
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-amber-50 border-amber-200 text-amber-800'
              }`}
            >
              {couriers.length > 0 ? (
                <>
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                  <span>
                    Serviceable via <strong>{fastestCourier?.name}</strong> · Estimated delivery in{' '}
                    <strong>{fastestCourier?.estimatedDeliveryDays || 5} days</strong>
                  </span>
                </>
              ) : (
                <>
                  <MapPin className="w-4 h-4 shrink-0" />
                  <span>Standard courier dispatch will be assigned for PIN {form.pincode}.</span>
                </>
              )}
            </div>
          )}

          {(validationError || externalError) && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{validationError || externalError}</span>
            </div>
          )}

          <div className="pt-3 border-t border-[#DDD8CE] space-y-3">
            <div className="flex items-center justify-between text-xs text-[#706B64]">
              <span className="flex items-center gap-1.5">
                <Truck className="w-3.5 h-3.5" />
                {itemCount} {itemCount === 1 ? 'item' : 'items'} · Print-on-demand dispatch
              </span>
              <span className="font-serif text-lg font-bold text-[#171717]">{totalLabel}</span>
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3.5 bg-[#171717] text-white hover:bg-[#333333] text-xs uppercase tracking-[0.2em] font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Opening Razorpay Checkout…</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>Continue to Razorpay · {totalLabel}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
