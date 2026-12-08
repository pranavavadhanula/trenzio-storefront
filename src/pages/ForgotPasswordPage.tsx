import React, { useState, useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import { LuxurySnowfall } from '../components/LuxurySnowfall';
import { AuthEditorialPanel } from '../components/auth/AuthEditorialPanel';
import { ApiError, authApi } from '../services/authClient';

type ResetStep = 'request' | 'reset' | 'success';

interface LocationState {
  email?: string;
}

export const ForgotPasswordPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const initialEmail = ((location.state as LocationState | null)?.email || '').trim().toLowerCase();

  const [step, setStep] = useState<ResetStep>('request');
  const [email, setEmail] = useState(initialEmail);
  const [registeredEmail, setRegisteredEmail] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [expiresInMinutes, setExpiresInMinutes] = useState(10);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [statusNotice, setStatusNotice] = useState('');

  const otpInputRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = window.setInterval(() => {
      setResendCooldown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (step === 'reset') {
      const timer = window.setTimeout(() => {
        otpInputRefs.current[0]?.focus();
      }, 60);
      return () => window.clearTimeout(timer);
    }
  }, [step]);

  const clearFeedback = () => {
    setError('');
    setErrorCode('');
    setStatusNotice('');
  };

  const applyResetError = (err: unknown, fallback: string) => {
    if (err instanceof ApiError) {
      setErrorCode(err.code || '');
      if (err.code === 'MAIL_NOT_CONFIGURED') {
        setError(
          'Automated OTP email delivery requires mail credentials on the server (Gmail SMTP / Resend). Please configure them or contact trevorishopping@gmail.com.'
        );
      } else if (err.status >= 500) {
        setError(
          'Our security verification service is temporarily unavailable. Please retry shortly or contact concierge at trevorishopping@gmail.com.'
        );
      } else {
        setError(err.message);
      }
      return;
    }
    setErrorCode('');
    setError(fallback);
  };

  const handleRequestOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter a valid registered email address.');
      return;
    }

    setIsLoading(true);
    try {
      const result = await authApi.requestPasswordResetOtp(cleanEmail);
      setRegisteredEmail(result.email || cleanEmail);
      setExpiresInMinutes(result.expiresInMinutes || 10);
      setResendCooldown(result.cooldownSeconds || 45);
      setOtpDigits(['', '', '', '', '', '']);
      setStatusNotice(result.message || `Verification OTP sent to ${result.email || cleanEmail}.`);
      setStep('reset');
    } catch (err) {
      applyResetError(err, 'Unable to dispatch OTP right now. Please try again shortly.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleResendOtp = async () => {
    if (resendCooldown > 0 || isResending || !registeredEmail) return;
    clearFeedback();
    setIsResending(true);

    try {
      const result = await authApi.requestPasswordResetOtp(registeredEmail);
      setExpiresInMinutes(result.expiresInMinutes || 10);
      setResendCooldown(result.cooldownSeconds || 45);
      setOtpDigits(['', '', '', '', '', '']);
      setStatusNotice(`A fresh 6-digit OTP was sent to ${result.email || registeredEmail}.`);
      otpInputRefs.current[0]?.focus();
    } catch (err) {
      applyResetError(err, 'Could not resend OTP right now. Please try again.');
    } finally {
      setIsResending(false);
    }
  };

  const handleOtpChange = (index: number, rawValue: string) => {
    const clean = rawValue.replace(/\D/g, '');
    if (!clean) {
      setOtpDigits((prev) => {
        const next = [...prev];
        next[index] = '';
        return next;
      });
      return;
    }

    if (clean.length > 1) {
      const spread = clean.slice(0, 6).split('');
      setOtpDigits((prev) => {
        const next = [...prev];
        for (let i = 0; i < 6; i++) {
          if (i >= index && spread[i - index] !== undefined) {
            next[i] = spread[i - index];
          }
        }
        return next;
      });
      const focusIdx = Math.min(5, index + spread.length);
      otpInputRefs.current[focusIdx]?.focus();
      return;
    }

    setOtpDigits((prev) => {
      const next = [...prev];
      next[index] = clean;
      return next;
    });
    if (index < 5) {
      otpInputRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !otpDigits[index] && index > 0) {
      otpInputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowLeft' && index > 0) {
      otpInputRefs.current[index - 1]?.focus();
    } else if (e.key === 'ArrowRight' && index < 5) {
      otpInputRefs.current[index + 1]?.focus();
    }
  };

  const handleOtpPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
    if (!pasted) return;
    e.preventDefault();

    const padded = Array.from({ length: 6 }, (_, i) => pasted[i] || '');
    setOtpDigits(padded);
    const focusIdx = Math.min(5, Math.max(0, pasted.length - 1));
    otpInputRefs.current[focusIdx]?.focus();
  };

  const handleResetPasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();

    const combinedOtp = otpDigits.join('');
    if (!/^\d{6}$/.test(combinedOtp)) {
      setError('Please enter all 6 digits of the verification OTP sent to your email.');
      return;
    }
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters long.');
      return;
    }
    if (!/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) {
      setError('New password must include at least one letter and one number.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match. Please verify your new password.');
      return;
    }

    setIsLoading(true);
    try {
      await authApi.resetPasswordWithOtp({
        email: registeredEmail,
        otp: combinedOtp,
        newPassword,
      });
      setStep('success');
    } catch (err) {
      applyResetError(err, 'Unable to verify OTP and update password. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  const passwordHasMinLen = newPassword.length >= 8;
  const passwordHasMix = /[A-Za-z]/.test(newPassword) && /[0-9]/.test(newPassword);
  const passwordsMatch = Boolean(confirmPassword) && newPassword === confirmPassword;

  return (
    <div className="relative min-h-screen w-full bg-[#EAE8E4] flex items-center justify-center p-3 sm:p-6 lg:p-10 font-sans overflow-hidden">
      {/* Matching luxury winter snowfall backdrop */}
      <LuxurySnowfall count={36} theme="dark-particles" />

      {/* Centered split card matching Login & Sign Up */}
      <div className="relative z-10 w-full max-w-4xl bg-white rounded-2xl sm:rounded-3xl shadow-xl overflow-hidden grid grid-cols-1 md:grid-cols-2 auth-card-in">
        {/* LEFT COLUMN: Dedicated Password Recovery & Email OTP Form */}
        <div className="p-6 sm:p-8 lg:p-10 flex flex-col justify-between bg-white relative z-10">
          {/* Top Navigation & Brand */}
          <div className="flex items-center justify-between mb-4 sm:mb-6">
            <Link
              to="/login"
              state={email ? { email: email.trim().toLowerCase() } : undefined}
              className="inline-flex items-center gap-1.5 text-xs sm:text-sm text-neutral-500 hover:text-black font-medium transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Login</span>
            </Link>
            <Link to="/" className="font-serif text-2xl sm:text-[26px] tracking-[0.26em] font-medium text-black">
              TREVORI
            </Link>
            <div className="w-12" />
          </div>

          <div className="w-full max-w-sm mx-auto">
            {/* Subtle 2-step indicator */}
            {step !== 'success' && (
              <div className="mb-5 flex items-center gap-2 text-[10px] uppercase tracking-[0.18em] text-neutral-400 font-medium">
                <span className={step === 'request' ? 'text-black font-semibold' : 'text-emerald-700'}>
                  01 &bull; Registered Email
                </span>
                <span className="text-neutral-300">/</span>
                <span className={step === 'reset' ? 'text-black font-semibold' : 'text-neutral-400'}>
                  02 &bull; OTP &amp; Password
                </span>
              </div>
            )}

            {step === 'request' && (
              <>
                <h1 className="font-serif text-3xl sm:text-4xl font-normal text-black mb-1 sm:mb-2">
                  Forgot Password
                </h1>
                <p className="text-xs text-neutral-500 font-light mb-5 leading-relaxed">
                  Enter your registered email ID below. Our automated verification service will dispatch a 6-digit OTP exclusively to registered accounts.
                </p>

                {error && (
                  <div
                    role="alert"
                    className="mb-4 p-3.5 bg-[#FAF6F5] border border-[#E2C8C5] text-[#6B2B25] text-xs rounded-lg animate-fade-in-subtle flex items-start gap-2.5"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#8E3B32]" />
                    <div className="space-y-1.5 flex-1 leading-relaxed">
                      <p>{error}</p>
                      {errorCode === 'EMAIL_NOT_REGISTERED' && (
                        <div className="pt-1 border-t border-[#E2C8C5]/70 flex items-center gap-2 text-[11px] text-[#5C4E4B]">
                          <span>New to TREVORI?</span>
                          <Link
                            to="/signup"
                            className="font-semibold text-[#171717] underline hover:text-neutral-600 transition-colors"
                          >
                            Create Account &rarr;
                          </Link>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <form onSubmit={handleRequestOtp} className="space-y-4">
                  <div>
                    <label htmlFor="reset-email" className="block text-[11px] uppercase tracking-wider text-neutral-500 font-medium mb-1.5">
                      Registered Email ID
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="reset-email"
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="w-full pl-10 pr-4 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors"
                      />
                    </div>
                  </div>

                  <div className="p-3 bg-[#F7F5F0] border border-[#E5E0D6] rounded-lg flex items-start gap-2.5 text-[11px] text-[#5E5A54] leading-relaxed">
                    <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#171717]" />
                    <span>
                      For security, OTP verification codes are generated and dispatched strictly to registered member email IDs only.
                    </span>
                  </div>

                  <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full py-3 bg-black hover:bg-neutral-800 text-white rounded-lg text-sm font-medium transition-colors duration-200 disabled:opacity-50 cursor-pointer shadow-sm"
                  >
                    {isLoading ? 'Sending OTP...' : 'Send Verification OTP'}
                  </button>
                </form>
              </>
            )}

            {step === 'reset' && (
              <>
                <h1 className="font-serif text-3xl sm:text-4xl font-normal text-black mb-1 sm:mb-2">
                  Reset Password
                </h1>
                <p className="text-xs text-neutral-500 font-light mb-4 leading-relaxed">
                  Enter the 6-digit OTP sent to <strong className="text-black font-medium">{registeredEmail}</strong> and choose your new password.
                </p>

                {statusNotice && !error && (
                  <div className="mb-4 p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-lg flex items-center justify-between gap-2">
                    <span className="leading-snug">{statusNotice}</span>
                    <button
                      type="button"
                      onClick={() => {
                        clearFeedback();
                        setStep('request');
                      }}
                      className="text-[11px] font-semibold underline shrink-0 hover:text-emerald-950 cursor-pointer"
                    >
                      Change Email
                    </button>
                  </div>
                )}

                {error && (
                  <div
                    role="alert"
                    className="mb-4 p-3.5 bg-[#FAF6F5] border border-[#E2C8C5] text-[#6B2B25] text-xs rounded-lg animate-fade-in-subtle flex items-start gap-2.5"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#8E3B32]" />
                    <span className="leading-relaxed">{error}</span>
                  </div>
                )}

                <form onSubmit={handleResetPasswordSubmit} className="space-y-3.5">
                  {/* 6-Digit OTP Input Boxes */}
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label className="text-[11px] uppercase tracking-wider text-neutral-500 font-medium">
                        6-Digit Email OTP
                      </label>
                      <button
                        type="button"
                        onClick={handleResendOtp}
                        disabled={resendCooldown > 0 || isResending}
                        className="text-[11px] font-medium text-black underline disabled:text-neutral-400 disabled:no-underline cursor-pointer disabled:cursor-not-allowed"
                      >
                        {isResending
                          ? 'Sending...'
                          : resendCooldown > 0
                          ? `Resend in ${resendCooldown}s`
                          : 'Resend OTP'}
                      </button>
                    </div>

                    <div className="grid grid-cols-6 gap-2">
                      {otpDigits.map((digit, index) => (
                        <input
                          key={index}
                          ref={(el) => {
                            otpInputRefs.current[index] = el;
                          }}
                          type="text"
                          inputMode="numeric"
                          autoComplete={index === 0 ? 'one-time-code' : 'off'}
                          maxLength={6}
                          value={digit}
                          onChange={(e) => handleOtpChange(index, e.target.value)}
                          onKeyDown={(e) => handleOtpKeyDown(index, e)}
                          onPaste={handleOtpPaste}
                          aria-label={`OTP digit ${index + 1}`}
                          className="w-full h-11 text-center font-mono text-base font-semibold bg-[#FBFBFB] border border-neutral-200 rounded-lg text-black focus:outline-none focus:border-black focus:bg-white transition-colors"
                        />
                      ))}
                    </div>
                    <p className="mt-1.5 text-[10px] text-neutral-400">
                      Valid for {expiresInMinutes} minutes &bull; Sent to {registeredEmail}
                    </p>
                  </div>

                  {/* New Password */}
                  <div>
                    <div className="relative">
                      <KeyRound className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type={showNewPassword ? 'text' : 'password'}
                        required
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder="New Password"
                        className="w-full pl-10 pr-10 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors"
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPassword(!showNewPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 transition-colors cursor-pointer"
                        aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                      >
                        {showNewPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                    <div className="mt-1.5 flex items-center gap-3 text-[10px]">
                      <span className={passwordHasMinLen ? 'text-emerald-700 font-medium' : 'text-neutral-400'}>
                        {passwordHasMinLen ? '✓' : '•'} 8+ chars
                      </span>
                      <span className={passwordHasMix ? 'text-emerald-700 font-medium' : 'text-neutral-400'}>
                        {passwordHasMix ? '✓' : '•'} Letters &amp; numbers
                      </span>
                    </div>
                  </div>

                  {/* Confirm New Password */}
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type={showConfirmPassword ? 'text' : 'password'}
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Confirm New Password"
                      className="w-full pl-10 pr-10 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 transition-colors cursor-pointer"
                      aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                    >
                      {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  {confirmPassword && (
                    <p className={`text-[10px] ${passwordsMatch ? 'text-emerald-700' : 'text-amber-700'}`}>
                      {passwordsMatch ? '✓ Passwords match' : 'Passwords do not match yet'}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full py-3 bg-black hover:bg-neutral-800 text-white rounded-lg text-sm font-medium transition-colors duration-200 disabled:opacity-50 cursor-pointer shadow-sm mt-1"
                  >
                    {isLoading ? 'Verifying & Updating...' : 'Verify OTP & Reset Password'}
                  </button>
                </form>
              </>
            )}

            {step === 'success' && (
              <div className="py-6 text-center space-y-4 animate-fade-in-subtle">
                <CheckCircle2 className="w-11 h-11 text-emerald-600 mx-auto" />
                <div>
                  <h1 className="font-serif text-3xl font-normal text-black mb-1.5">
                    Password Updated
                  </h1>
                  <p className="text-xs text-neutral-500 font-light leading-relaxed max-w-xs mx-auto">
                    Your password for <strong className="text-black font-medium">{registeredEmail}</strong> has been securely reset. You can now sign in with your new credentials.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    navigate('/login', {
                      state: { email: registeredEmail, resetSuccess: true },
                    })
                  }
                  className="w-full py-3 bg-black hover:bg-neutral-800 text-white rounded-lg text-sm font-medium transition-colors duration-200 cursor-pointer shadow-sm"
                >
                  Continue to Login
                </button>
              </div>
            )}

            <div className="mt-6 text-center text-xs text-neutral-500">
              Remembered your password?{' '}
              <Link
                to="/login"
                state={email ? { email: email.trim().toLowerCase() } : undefined}
                className="font-semibold text-black underline hover:text-neutral-700 transition-colors"
              >
                Sign In
              </Link>
            </div>
          </div>

          <div />
        </div>

        {/* RIGHT COLUMN: Shared Animated Editorial Panel */}
        <AuthEditorialPanel />
      </div>
    </div>
  );
};
