import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useShop } from '../context/ShopContext';
import { Eye, EyeOff, CheckCircle2, AlertCircle, ArrowRight, KeyRound } from 'lucide-react';
import { LuxurySnowfall } from '../components/LuxurySnowfall';
import { AuthEditorialPanel } from '../components/auth/AuthEditorialPanel';
import { authApi, ApiError, AuthUser } from '../services/authClient';
import { publicEnv } from '../config/env';
import {
  buildGoogleOAuthRedirectUrl,
  consumeGoogleOAuthState,
  createGoogleOAuthState,
} from '../services/googleOAuthState.mjs';

interface LoginPageProps {
  initialMode?: 'login' | 'signup';
}

export const LoginPage: React.FC<LoginPageProps> = ({ initialMode }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, logout, user, isLoggedIn } = useShop();

  // Mode: login, signup, or forgot password
  const isInitialSignUp = initialMode === 'signup' || location.pathname === '/signup';
  const [isSignUp, setIsSignUp] = useState(isInitialSignUp);
  const [isForgotPassword, setIsForgotPassword] = useState(false);
  const [resetStep, setResetStep] = useState<'request' | 'verify'>('request');
  const [resetOtp, setResetOtp] = useState('');
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [resetConfirmPassword, setResetConfirmPassword] = useState('');
  const [resetStatusNotice, setResetStatusNotice] = useState('');

  // Form Fields
  const initialEmail = (location.state as { email?: string } | null)?.email || '';
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [identifier, setIdentifier] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [error, setError] = useState('');
  const [errorCode, setErrorCode] = useState('');
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [success, setSuccess] = useState(false);

  const clearErrorState = () => {
    setError('');
    setErrorCode('');
    setErrorStatus(null);
  };

  const applyAuthError = (err: unknown, fallback: string) => {
    if (err instanceof ApiError) {
      setErrorCode(err.code || '');
      setErrorStatus(err.status);
      if (err.code === 'MAIL_NOT_CONFIGURED') {
        setError(
          'Automated OTP email delivery is not enabled on this server yet. If you use Gmail, sign in directly with Google below or email trevorishopping@gmail.com for assistance.'
        );
      } else if (err.status >= 500) {
        console.error('[LoginPage] Authentication service unavailable:', err.message);
        setError(
          'Authentication is temporarily unavailable right now. Please try again in a moment or reach us at trevorishopping@gmail.com.'
        );
      } else {
        setError(err.message);
      }
      return;
    }
    setErrorCode('');
    setErrorStatus(null);
    setError(fallback);
  };

  const completeAuthSession = useCallback(
    (authUser: AuthUser, fallbackProvider: 'email' | 'google' = 'email', delayMs = 400) => {
      login({
        id: authUser.id,
        name: authUser.name,
        email: authUser.email,
        picture: authUser.picture,
        phone: authUser.phone,
        tier: authUser.tier,
        creditsINR: authUser.creditsINR,
        points: authUser.points,
        joinedDate: authUser.joinedDate,
        authProvider: authUser.authProvider || fallbackProvider,
        hasPassword: authUser.hasPassword,
      });
      setIsLoading(false);
      setSuccess(true);
      setTimeout(() => {
        navigate('/#wardrobe');
      }, delayMs);
    },
    [login, navigate]
  );

  const switchAuthMode = (targetSignUp: boolean) => {
    clearErrorState();
    setIsForgotPassword(false);
    setResetStep('request');
    setResetStatusNotice('');
    setIsSignUp(targetSignUp);
    navigate(targetSignUp ? '/signup' : '/login', {
      state: identifier ? { email: identifier } : undefined,
    });
  };

  // Synchronize mode if URL changes or show forwarded OAuth redirect errors
  useEffect(() => {
    const routeState = (location.state as { email?: string; authError?: string } | null) || null;
    if (routeState?.email && !identifier) {
      setIdentifier(routeState.email);
    }
    if (location.pathname === '/signup') {
      setIsSignUp(true);
      setIsForgotPassword(false);
      clearErrorState();
    } else if (location.pathname === '/login') {
      setIsSignUp(false);
      setIsForgotPassword(false);
      clearErrorState();
    }
    if (routeState?.authError) {
      setError(routeState.authError);
    }
  }, [location.pathname, location.state]);

  // Process access_token or error if returning directly to /login or /signup from Google OAuth redirect
  useEffect(() => {
    if (!window.location.hash) return;
    if (!window.location.hash.includes('access_token=') && !window.location.hash.includes('error=')) {
      return;
    }

    const hashParams = new URLSearchParams(window.location.hash.substring(1));
    const oauthError = hashParams.get('error');
    const accessToken = hashParams.get('access_token');

    if (!consumeGoogleOAuthState(hashParams.get('state'))) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setIsLoading(false);
      setError('Google sign-in could not be verified. Please try again.');
      return;
    }

    if (oauthError) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setIsLoading(false);
      setError(
        oauthError === 'access_denied'
          ? 'Google authentication was cancelled.'
          : 'Google sign-in could not be completed. Please try again.'
      );
      return;
    }

    if (accessToken) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setIsLoading(true);
      authApi
        .google(accessToken)
        .then((gUser) => completeAuthSession(gUser, 'google', 400))
        .catch((err) => {
          console.error('Google sign-in failed:', err);
          setIsLoading(false);
          applyAuthError(err, 'Could not verify Google authentication. Please try again.');
        });
    }
  }, [completeAuthSession]);

  const redirectToGoogleOAuth = () => {
    if (!publicEnv.googleClientId) {
      setIsLoading(false);
      setError('Google sign-in is not configured. Please use your email and password.');
      return;
    }

    try {
      const state = createGoogleOAuthState();
      window.location.href = buildGoogleOAuthRedirectUrl({
        clientId: publicEnv.googleClientId,
        redirectUri: window.location.origin,
        state,
      });
    } catch {
      setIsLoading(false);
      setError('Google sign-in could not be started in this browser. Please try again or use email and password.');
    }
  };

  const handleGoogleLogin = () => {
    setIsLoading(true);
    clearErrorState();

    if (!publicEnv.googleClientId) {
      setIsLoading(false);
      setError('Google sign-in is not configured. Please use your email and password.');
      return;
    }

    if (typeof window !== 'undefined' && (window as any).google?.accounts?.oauth2) {
      try {
        const client = (window as any).google.accounts.oauth2.initTokenClient({
          client_id: publicEnv.googleClientId,
          scope: 'email profile openid',
          callback: async (tokenResponse: any) => {
            if (tokenResponse && tokenResponse.access_token) {
              try {
                const gUser = await authApi.google(tokenResponse.access_token);
                completeAuthSession(gUser, 'google', 400);
              } catch (err) {
                setIsLoading(false);
                applyAuthError(err, 'Could not read user profile from Google. Please try again.');
              }
            } else {
              setIsLoading(false);
              setError('Google authentication was cancelled.');
            }
          },
          error_callback: (gisErr: { type?: string } | undefined) => {
            if (gisErr?.type === 'popup_failed_to_open') {
              redirectToGoogleOAuth();
              return;
            }
            setIsLoading(false);
            setError('Google sign-in popup was closed or blocked. Please try again.');
          },
        });
        client.requestAccessToken();
        return;
      } catch (err) {
        console.warn('GIS client failed, falling back to redirect:', err);
      }
    }

    redirectToGoogleOAuth();
  };

  const handleSocialLogin = (provider: 'google') => {
    if (provider === 'google') {
      handleGoogleLogin();
    }
  };

  const submitRegistration = async (googleAccessToken?: string) => {
    clearErrorState();

    const cleanName = fullName.trim();
    const cleanEmail = identifier.trim().toLowerCase();
    const cleanPhone = phone.trim();
    // Never trim passwords: what the customer types is what gets hashed.
    const cleanPassword = password;

    if (!cleanName || cleanName.length < 2) {
      setError('Please provide your full name.');
      return;
    }
    if (!cleanPhone || cleanPhone.replace(/\D/g, '').length < 7) {
      setError('Please provide a valid contact number (at least 7 digits).');
      return;
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please provide a valid email address.');
      return;
    }
    if (!cleanPassword || cleanPassword.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (!/[A-Za-z]/.test(cleanPassword) || !/[0-9]/.test(cleanPassword)) {
      setError('Password must include at least one letter and one number.');
      return;
    }
    if (cleanPassword !== confirmPassword) {
      setError('Passwords do not match. Please verify your password.');
      return;
    }

    setIsLoading(true);

    try {
      const newUser = await authApi.register({
        name: cleanName,
        email: cleanEmail,
        phone: cleanPhone,
        password: cleanPassword,
        ...(googleAccessToken ? { googleAccessToken } : {}),
      });

      completeAuthSession({ ...newUser, hasPassword: newUser.hasPassword ?? true }, 'email', 500);
    } catch (err) {
      setIsLoading(false);
      applyAuthError(err, 'Registration could not be completed. Please review your details and try again.');
    }
  };

  // Sign Up Submission Handler
  const handleSignUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitRegistration();
  };

  // Verify Google ownership once to let Google-only users set a password during Sign Up
  const handleGoogleVerifyAndRegister = () => {
    if (!publicEnv.googleClientId) {
      setIsLoading(false);
      setError('Google sign-in is not configured. Please use your email and password.');
      return;
    }

    if (typeof window !== 'undefined' && (window as any).google?.accounts?.oauth2) {
      try {
        setIsLoading(true);
        const client = (window as any).google.accounts.oauth2.initTokenClient({
          client_id: publicEnv.googleClientId,
          scope: 'email profile openid',
          hint: identifier.trim().toLowerCase() || undefined,
          callback: async (tokenResponse: any) => {
            if (tokenResponse && tokenResponse.access_token) {
              await submitRegistration(tokenResponse.access_token);
            } else {
              setIsLoading(false);
              setError('Google verification was cancelled.');
            }
          },
          error_callback: () => {
            setIsLoading(false);
            setError('Google verification popup was closed or blocked. Please try again.');
          },
        });
        client.requestAccessToken();
        return;
      } catch (err) {
        console.warn('GIS verification failed, falling back to redirect:', err);
      }
    }

    redirectToGoogleOAuth();
  };

  // Login Submission Handler - STRICT AUTHENTICATION
  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearErrorState();

    const cleanInput = identifier.trim().toLowerCase();
    // Never trim passwords: what the customer types is what gets hashed.
    const cleanPassword = password;

    if (!cleanInput) {
      setError('Please enter your email address.');
      return;
    }
    if (!cleanPassword) {
      setError('Please enter your password to continue.');
      return;
    }

    setIsLoading(true);

    try {
      const authUser = await authApi.login(cleanInput, cleanPassword);
      completeAuthSession(authUser, 'email', 400);
    } catch (err) {
      setIsLoading(false);
      applyAuthError(err, 'Unable to reach our authentication service right now. Please try again shortly.');
    }
  };

  const openForgotPasswordMode = () => {
    clearErrorState();
    setResetStep('request');
    setResetOtp('');
    setResetNewPassword('');
    setResetConfirmPassword('');
    setResetStatusNotice('');
    setIsSignUp(false);
    setIsForgotPassword(true);
  };

  const handleRequestResetOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    clearErrorState();
    setResetStatusNotice('');

    const cleanEmail = identifier.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter a valid registered email address.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await authApi.requestPasswordResetOtp(cleanEmail);
      setIsLoading(false);
      setResetStatusNotice(res.message);
      setResetStep('verify');
    } catch (err) {
      setIsLoading(false);
      applyAuthError(err, 'Unable to send verification code right now. Please try again.');
    }
  };

  const handleCompletePasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    clearErrorState();

    const cleanEmail = identifier.trim().toLowerCase();
    const cleanOtp = resetOtp.replace(/\s+/g, '');

    if (!/^\d{6}$/.test(cleanOtp)) {
      setError('Please enter the 6-digit verification code sent to your email.');
      return;
    }
    if (resetNewPassword.length < 8 || !/[A-Za-z]/.test(resetNewPassword) || !/[0-9]/.test(resetNewPassword)) {
      setError('New password must be at least 8 characters with letters and numbers.');
      return;
    }
    if (resetNewPassword !== resetConfirmPassword) {
      setError('Passwords do not match. Please verify your new password.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await authApi.resetPasswordWithOtp({
        email: cleanEmail,
        otp: cleanOtp,
        newPassword: resetNewPassword,
      });
      setIsLoading(false);
      setIsForgotPassword(false);
      setResetStep('request');
      setPassword('');
      setResetStatusNotice(res.message || 'Password updated cleanly. You can log in below.');
    } catch (err) {
      setIsLoading(false);
      applyAuthError(err, 'Could not verify the code and reset your password. Please try again.');
    }
  };

  return (
    <div className="relative min-h-screen w-full bg-[#EAE8E4] flex items-center justify-center p-3 sm:p-6 lg:p-10 font-sans overflow-hidden">
      {/* Full-Page Luxury Snowfall Background: Darker & clearly visible against the light ivory canvas */}
      <LuxurySnowfall count={36} theme="dark-particles" />

      {/* Centered Modal Card matching the exact Dribbble reference */}
      <div className="relative z-10 w-full max-w-4xl bg-white rounded-2xl sm:rounded-3xl shadow-xl overflow-hidden grid grid-cols-1 md:grid-cols-2 auth-card-in">
        
        {/* LEFT COLUMN: Clean Minimalist Auth Form */}
        <div className="p-6 sm:p-8 lg:p-10 flex flex-col justify-between bg-white relative z-10">
          {/* Top Bar: Back Link & Centered Brand Logo */}
          <div className="flex items-center justify-between mb-4 sm:mb-6">
            <Link
              to="/"
              className="text-xs sm:text-sm text-neutral-500 hover:text-black font-medium transition-colors"
            >
              Back
            </Link>
            <Link to="/" className="font-serif text-2xl sm:text-[26px] tracking-[0.26em] font-medium text-black">
              TREVORI
            </Link>
            <div className="w-10" /> {/* Spacing balance */}
          </div>

          {/* Form Content */}
          <div className="w-full max-w-sm mx-auto">
            <h1 className="font-serif text-3xl sm:text-4xl font-normal text-black mb-1 sm:mb-2">
              {isForgotPassword ? 'Reset Password' : isSignUp ? 'Create Account' : 'Login'}
            </h1>
            <p className="text-xs text-neutral-400 font-light mb-4 sm:mb-6">
              {isForgotPassword
                ? 'Verify your registered email to set a new vault password.'
                : isSignUp
                ? 'Join the Trevori Atelier & Noir Member Privileges.'
                : 'Welcome back to your Trevori Atelier vault.'}
            </p>

            {isLoggedIn && (
              <div className="mb-4 p-3 bg-neutral-50 border border-neutral-200 rounded-lg flex items-center justify-between text-xs text-neutral-600">
                <span>Signed in as <strong className="text-black">{user?.name}</strong></span>
                <button
                  type="button"
                  onClick={() => logout()}
                  className="underline text-red-500 hover:text-red-700 font-medium ml-2 cursor-pointer"
                >
                  Sign Out
                </button>
              </div>
            )}

            {resetStatusNotice && !error && (
              <div className="mb-4 p-3.5 bg-[#F4F8F5] border border-[#C6DEC9] text-[#1E4D2B] text-xs rounded-lg animate-fade-in-subtle flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#2E7D44]" />
                <span className="leading-relaxed">{resetStatusNotice}</span>
              </div>
            )}

            {error && errorCode === 'GOOGLE_VERIFY_TO_SET_PASSWORD' ? (
              <div
                role="status"
                className="mb-4 p-3.5 bg-[#F7F5F0] border border-[#D4CEC3] text-[#171717] text-xs rounded-lg animate-fade-in-subtle space-y-2.5"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#706B64]" />
                  <div className="space-y-1">
                    <p className="font-semibold text-[#171717]">Complete Password Setup</p>
                    <p className="text-[#5E5A54] leading-relaxed">{error}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleGoogleVerifyAndRegister}
                  disabled={isLoading}
                  className="w-full py-2 px-3 bg-[#171717] hover:bg-neutral-800 text-white rounded-md text-xs font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <span>Verify with Google &amp; Set Password</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : error ? (
              <div
                role="alert"
                className="mb-4 p-3.5 bg-[#FAF6F5] border border-[#E2C8C5] text-[#6B2B25] text-xs rounded-lg animate-fade-in-subtle flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#8E3B32]" />
                <div className="space-y-1.5 flex-1 leading-relaxed">
                  <p>{error}</p>
                  {((!isSignUp && errorStatus === 401) || errorCode === 'EMAIL_NOT_REGISTERED') && (
                    <div className="pt-1.5 border-t border-[#E2C8C5]/70 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[#5C4E4B]">
                      <span>Haven&apos;t set an email password yet?</span>
                      <button
                        type="button"
                        onClick={() => switchAuthMode(true)}
                        className="font-semibold text-[#171717] underline hover:text-neutral-600 transition-colors cursor-pointer"
                      >
                        Create Account &rarr;
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : null}

            {success ? (
              <div className="py-10 text-center animate-fade-in-subtle">
                <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto mb-3 animate-bounce" />
                <h3 className="font-serif text-xl font-normal text-black mb-1">
                  {isSignUp ? 'Account Created Successfully' : 'Access Confirmed'}
                </h3>
                <p className="text-xs text-neutral-500 font-light">
                  Preparing your personal concierge profile...
                </p>
              </div>
            ) : isForgotPassword ? (
              /* ================= FORGOT PASSWORD OTP FLOW ================= */
              <div className="space-y-3.5">
                {resetStep === 'request' ? (
                  <form onSubmit={handleRequestResetOtp} className="space-y-3.5">
                    <div>
                      <input
                        type="email"
                        required
                        value={identifier}
                        onChange={(e) => {
                          setIdentifier(e.target.value);
                          if (error) clearErrorState();
                        }}
                        placeholder="Registered Email Address"
                        className="w-full px-4 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isLoading}
                      className="w-full py-3 bg-black hover:bg-neutral-800 text-white rounded-lg text-sm font-medium transition-colors duration-200 disabled:opacity-50 cursor-pointer shadow-sm flex items-center justify-center gap-2"
                    >
                      <KeyRound className="w-4 h-4" />
                      <span>{isLoading ? 'Sending OTP...' : 'Send 6-Digit Verification OTP'}</span>
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleCompletePasswordReset} className="space-y-3">
                    <div>
                      <input
                        type="text"
                        inputMode="numeric"
                        required
                        value={resetOtp}
                        onChange={(e) => {
                          setResetOtp(e.target.value);
                          if (error) clearErrorState();
                        }}
                        placeholder="6-Digit Email OTP"
                        className="w-full px-4 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors font-mono tracking-widest"
                      />
                    </div>
                    <div>
                      <input
                        type="password"
                        required
                        value={resetNewPassword}
                        onChange={(e) => {
                          setResetNewPassword(e.target.value);
                          if (error) clearErrorState();
                        }}
                        placeholder="New Password (min. 8, letters + numbers)"
                        className="w-full px-4 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors"
                      />
                    </div>
                    <div>
                      <input
                        type="password"
                        required
                        value={resetConfirmPassword}
                        onChange={(e) => {
                          setResetConfirmPassword(e.target.value);
                          if (error) clearErrorState();
                        }}
                        placeholder="Confirm New Password"
                        className="w-full px-4 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={isLoading}
                      className="w-full py-3 bg-black hover:bg-neutral-800 text-white rounded-lg text-sm font-medium transition-colors duration-200 disabled:opacity-50 cursor-pointer shadow-sm"
                    >
                      {isLoading ? 'Updating Password...' : 'Verify OTP & Update Password'}
                    </button>
                  </form>
                )}

                <div className="text-center pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      clearErrorState();
                      setIsForgotPassword(false);
                      setResetStatusNotice('');
                    }}
                    className="text-xs text-neutral-500 hover:text-black underline transition-colors cursor-pointer"
                  >
                    &larr; Back to Login
                  </button>
                </div>
              </div>
            ) : isSignUp ? (
              /* ================= SIGN UP FORM ================= */
              <form onSubmit={handleSignUpSubmit} className="space-y-3">
                {/* Full Name */}
                <div>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value);
                      if (error) clearErrorState();
                    }}
                    placeholder="Full Name (e.g. Pranav Avadhanula)"
                    className="w-full px-4 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors"
                  />
                </div>

                {/* Mobile Number */}
                <div>
                  <input
                    type="tel"
                    required
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.target.value);
                      if (error) clearErrorState();
                    }}
                    placeholder="Mobile Number (+91)"
                    className="w-full px-4 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors"
                  />
                </div>

                {/* Email Address */}
                <div>
                  <input
                    type="email"
                    required
                    value={identifier}
                    onChange={(e) => {
                      setIdentifier(e.target.value);
                      if (error) clearErrorState();
                    }}
                    placeholder="Email Address"
                    className="w-full px-4 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors"
                  />
                </div>

                {/* Set Password with Show/Hide toggle */}
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error) clearErrorState();
                    }}
                    placeholder="Set Password (min. 8, letters + numbers)"
                    className="w-full px-4 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 transition-colors cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                {/* Confirm Password with Show/Hide toggle */}
                <div className="relative">
                  <input
                    type={showConfirmPassword ? 'text' : 'password'}
                    required
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (error) clearErrorState();
                    }}
                    placeholder="Confirm Password"
                    className="w-full px-4 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 transition-colors cursor-pointer"
                  >
                    {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                {/* Solid Black Sign Up Button */}
                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full py-3 bg-black hover:bg-neutral-800 text-white rounded-lg text-sm font-medium transition-colors duration-200 disabled:opacity-50 cursor-pointer shadow-sm mt-1"
                >
                  {isLoading ? 'Creating Account...' : 'Create Account'}
                </button>
              </form>
            ) : (
              /* ================= LOGIN FORM ================= */
              <form onSubmit={handleLoginSubmit} className="space-y-3.5">
                {/* Email Input */}
                <div>
                  <input
                    type="email"
                    required
                    value={identifier}
                    onChange={(e) => {
                      setIdentifier(e.target.value);
                      if (error) clearErrorState();
                    }}
                    placeholder="Email"
                    className="w-full px-4 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors"
                  />
                </div>

                {/* Password Input with Show/Hide toggle */}
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (error) clearErrorState();
                    }}
                    placeholder="Password"
                    className="w-full px-4 py-2.5 bg-[#FBFBFB] border border-neutral-200 rounded-lg text-sm text-black placeholder-neutral-400 focus:outline-none focus:border-black focus:bg-white transition-colors pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700 transition-colors cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>

                {/* Forgot Password Link */}
                <div className="text-right">
                  <button
                    type="button"
                    onClick={openForgotPasswordMode}
                    className="text-xs text-neutral-500 hover:text-black transition-colors font-normal cursor-pointer"
                  >
                    Forgot Password?
                  </button>
                </div>

                {/* Solid Black Login Button */}
                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full py-3 bg-black hover:bg-neutral-800 text-white rounded-lg text-sm font-medium transition-colors duration-200 disabled:opacity-50 cursor-pointer shadow-sm"
                >
                  {isLoading ? 'Signing in...' : 'Login'}
                </button>
              </form>
            )}

            {/* Divider: or login/sign up with in one line */}
            <div className="my-4 sm:my-5 flex items-center justify-center">
              <div className="border-t border-neutral-200 flex-1" />
              <span className="px-3 text-[11px] text-neutral-400 uppercase tracking-wider whitespace-nowrap shrink-0">
                {isSignUp ? 'or sign up with' : 'or login with'}
              </span>
              <div className="border-t border-neutral-200 flex-1" />
            </div>

            {/* Social Logins */}
            <div className="space-y-2.5">
              {/* Google Button */}
              <button
                type="button"
                disabled={isLoading}
                onClick={() => handleSocialLogin('google')}
                className="w-full py-2.5 px-4 border border-neutral-200 hover:border-neutral-400 rounded-lg bg-white text-sm font-medium text-neutral-700 flex items-center justify-center gap-2.5 transition-colors cursor-pointer shadow-sm disabled:opacity-50"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
                </svg>
                <span>{isSignUp ? 'Sign up with Google' : 'Login with Google'}</span>
              </button>
            </div>

            {/* Bottom Toggle Link between Login and Sign Up */}
            <div className="mt-5 text-center text-xs text-neutral-500">
              {isSignUp ? (
                <>
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => switchAuthMode(false)}
                    className="font-semibold text-black underline hover:text-neutral-700 transition-colors cursor-pointer"
                  >
                    Log In
                  </button>
                </>
              ) : (
                <>
                  Don&apos;t have an account?{' '}
                  <button
                    type="button"
                    onClick={() => switchAuthMode(true)}
                    className="font-semibold text-black underline hover:text-neutral-700 transition-colors cursor-pointer"
                  >
                    Sign Up
                  </button>
                </>
              )}
            </div>
          </div>

          <div /> {/* Bottom spacing */}
        </div>

        {/* RIGHT COLUMN: Animated editorial campaign panel (shared by Login & Sign Up) */}
        <AuthEditorialPanel />

      </div>
    </div>
  );
};
