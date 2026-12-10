import React, { useEffect } from 'react';
import { BrowserRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { ShopProvider, useShop } from './context/ShopContext';
import { AIStylistProvider } from './context/AIStylistContext';
import { Navbar } from './components/Navbar';
import { Footer } from './components/Footer';
import { FuturisticScrollbar } from './components/FuturisticScrollbar';

// Global Drawers & Modals
import { CartDrawer } from './components/CartDrawer';
import { WishlistDrawer } from './components/WishlistDrawer';
import { SearchModal } from './components/SearchModal';
import { SizingModal } from './components/SizingModal';

// Multi-Page Views with Distinct Shareable URLs & Separate Tabs
import { HomePage } from './pages/HomePage';
import { CollectionsPage } from './pages/CollectionsPage';
import { ProductDetailPage } from './pages/ProductDetailPage';
import { CartPage } from './pages/CartPage';
import { WishlistPage } from './pages/WishlistPage';
import { AboutPage } from './pages/AboutPage';
import { ContactPage } from './pages/ContactPage';
import { VirtualTryOnPage } from './pages/VirtualTryOnPage';
import { LoginPage } from './pages/LoginPage';
import { SignUpPage } from './pages/SignUpPage';
import { DashboardPage } from './pages/DashboardPage';
import { AIStylistPage } from './pages/AIStylistPage';
import { authApi, ApiError } from './services/authClient';
import { OrderConfirmationPage } from './pages/OrderConfirmationPage';

// Trevori AI Personal Stylist Floating Widget
import { TrevoriAIWidget } from './components/ai/TrevoriAIWidget';

// The owner console is code-split so customer bundles never eagerly load it.
const AdminDashboardPage = React.lazy(() =>
  import('./pages/AdminDashboardPage').then((module) => ({ default: module.AdminDashboardPage }))
);

// Automatically scrolls to top on navigation, or to an anchored section (e.g. #wardrobe)
function ScrollToTop() {
  const { pathname, hash } = useLocation();
  useEffect(() => {
    if (hash) {
      const id = decodeURIComponent(hash.replace('#', ''));
      const timer = window.setTimeout(() => {
        const el = document.getElementById(id);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        else window.scrollTo(0, 0);
      }, 80);
      return () => window.clearTimeout(timer);
    }
    window.scrollTo(0, 0);
  }, [pathname, hash]);
  return null;
}

function MainStorefront() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { login } = useShop();
  const isAuthPage = pathname === '/login' || pathname === '/signup';
  const isAdminPage = pathname.startsWith('/admin');
  const hideCustomerChrome = isAuthPage || isAdminPage;

  // Listen for Google OAuth callback hash on non-auth routes
  useEffect(() => {
    if (isAuthPage || !window.location.hash) return;
    const rawHash = window.location.hash;
    if (!rawHash.includes('access_token=') && !rawHash.includes('error=')) return;

    const hashParams = new URLSearchParams(rawHash.substring(1));
    const accessToken = hashParams.get('access_token');
    const oauthError = hashParams.get('error');

    if (oauthError) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      navigate('/login', {
        replace: true,
        state: {
          authError:
            oauthError === 'access_denied'
              ? 'Google authentication was cancelled.'
              : 'Google sign-in could not be completed. Please try again.',
        },
      });
      return;
    }

    if (accessToken) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      authApi
        .google(accessToken)
        .then((profile) => {
          login({
            id: profile.id,
            name: profile.name,
            email: profile.email,
            picture: profile.picture,
            phone: profile.phone,
            tier: profile.tier,
            creditsINR: profile.creditsINR,
            points: profile.points,
            joinedDate: profile.joinedDate,
            authProvider: 'google',
            hasPassword: profile.hasPassword,
          });
          navigate('/#wardrobe');
        })
        .catch((err) => {
          console.error('Google token callback failed:', err);
          const msg =
            err instanceof ApiError && err.status < 500
              ? err.message
              : 'Could not complete Google sign-in right now. Please try again or use your email and password.';
          navigate('/login', { replace: true, state: { authError: msg } });
        });
    }
  }, [isAuthPage, login, navigate]);

  return (
    <div className="min-h-screen w-full max-w-full bg-[#F4F1EA] text-[#171717] flex flex-col font-sans selection:bg-[#DDD8CE] selection:text-[#171717]">
      <ScrollToTop />

      {/* 1. Minimal Sticky Navigation */}
      {!hideCustomerChrome && <Navbar />}

      {/* Main Multi-Page Routed Content */}
      <main className="flex-1 w-full max-w-full bg-[#F4F1EA]">
        <React.Suspense fallback={<div className="min-h-[60vh]" />}>
        <Routes>
          {/* Home Page: 12-Section Editorial Homepage */}
          <Route path="/" element={<HomePage />} />
          <Route path="/lookbook" element={<HomePage scrollTo="lookbook" />} />

          {/* Dedicated Collections Catalog Pages */}
          <Route path="/collections" element={<CollectionsPage />} />
          <Route path="/collections/:category" element={<CollectionsPage />} />

          {/* Dedicated Product Detail Page (PDP) */}
          <Route path="/products/:id" element={<ProductDetailPage />} />
          <Route path="/products/*" element={<ProductDetailPage />} />
          <Route path="/product/:id" element={<ProductDetailPage />} />
          <Route path="/product/*" element={<ProductDetailPage />} />

          {/* Dedicated Shopping Bag Page */}
          <Route path="/cart" element={<CartPage />} />

          {/* Razorpay Payment Confirmation */}
          <Route path="/order-confirmed" element={<OrderConfirmationPage />} />

          {/* Dedicated Saved Wishlist Page */}
          <Route path="/wishlist" element={<WishlistPage />} />

          {/* Brand Philosophy & Craftsmanship */}
          <Route path="/about" element={<AboutPage />} />

          {/* Atelier Concierge & Support */}
          <Route path="/contact" element={<ContactPage />} />

          {/* 3D Virtual Try-On Studio */}
          <Route path="/try-on" element={<VirtualTryOnPage />} />

          {/* Customer Login & Registration */}
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignUpPage />} />

          {/* Customer Account Dashboard */}
          <Route path="/account" element={<DashboardPage />} />
          <Route path="/dashboard" element={<DashboardPage />} />

          {/* Private Executive Owner Admin Portal (Restricted Gate) */}
          <Route path="/admin" element={<AdminDashboardPage />} />
          <Route path="/admin/login" element={<AdminDashboardPage />} />

          {/* Trevori AI Personal Shopping Stylist Studio */}
          <Route path="/ai-stylist" element={<AIStylistPage />} />

          {/* Fallback Catch-All */}
          <Route path="*" element={<HomePage />} />
        </Routes>
        </React.Suspense>
      </main>

      {/* 12. Premium Footer */}
      {!hideCustomerChrome && <Footer />}

      {/* Custom Futuristic Right-Side Vertical Scrollbar */}
      <FuturisticScrollbar />

      {/* Global Slide-Over Drawers & Modals */}
      <CartDrawer />
      <WishlistDrawer />
      <SearchModal />
      <SizingModal />

      {/* Floating 24/7 AI Stylist Assistant (hidden on full-page AI Studio & auth/admin) */}
      {!hideCustomerChrome && !pathname.startsWith('/ai-stylist') && <TrevoriAIWidget />}
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <ShopProvider>
        <AIStylistProvider>
          <MainStorefront />
        </AIStylistProvider>
      </ShopProvider>
    </BrowserRouter>
  );
}

export default App;
