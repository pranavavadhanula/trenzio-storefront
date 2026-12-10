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
import { consumeGoogleOAuthState } from './services/googleOAuthState.mjs';
import { OrderConfirmationPage } from './pages/OrderConfirmationPage';

// Trevori AI Personal Stylist Floating Widget
import { TrevoriAIWidget } from './components/ai/TrevoriAIWidget';

const CANONICAL_ORIGIN = 'https://www.trevori.store';

function upsertMeta(attribute: 'name' | 'property', key: string, content: string) {
  let element = document.head.querySelector<HTMLMetaElement>(`meta[${attribute}="${key}"]`);
  if (!element) {
    element = document.createElement('meta');
    element.setAttribute(attribute, key);
    document.head.appendChild(element);
  }
  element.content = content;
}

function upsertStructuredData(value: Record<string, unknown>) {
  let element = document.head.querySelector<HTMLScriptElement>('#trevori-structured-data');
  if (!element) {
    element = document.createElement('script');
    element.id = 'trevori-structured-data';
    element.type = 'application/ld+json';
    document.head.appendChild(element);
  }
  element.textContent = JSON.stringify(value);
}

function CanonicalMetadata() {
  const { pathname } = useLocation();
  const { products } = useShop();

  useEffect(() => {
    // Do not collapse interior slashes: Shopify product IDs are GIDs such as
    // `gid://shopify/Product/...` and the product route accepts that full ID.
    const cleanPath = pathname.replace(/\/$/, '') || '/';
    const productAlias = cleanPath.match(/^\/product\/(.+)$/);
    let canonicalPath = cleanPath === '/lookbook'
      ? '/'
      : productAlias
        ? `/products/${productAlias[1]}`
        : cleanPath;
    const productRoute = cleanPath.match(/^\/(?:products|product)\/(.+)$/);
    const privatePath = /^\/(admin|account|dashboard|cart|wishlist|login|signup|order-confirmed)(\/|$)/.test(cleanPath);
    const knownPublicPath = cleanPath === '/' || cleanPath === '/lookbook' ||
      cleanPath === '/collections' || cleanPath.startsWith('/collections/') ||
      cleanPath.startsWith('/products/') || cleanPath.startsWith('/product/') ||
      ['/about', '/contact', '/try-on', '/ai-stylist'].includes(cleanPath);

    let title = 'TREVORI — Contemporary Streetwear & Luxury Lifestyle';
    let description = 'Contemporary streetwear. Refined essentials. A different perspective on everyday dressing.';
    let activeProduct;
    if (cleanPath === '/about') title = 'About Trevori | Contemporary Streetwear';
    else if (cleanPath === '/contact') title = 'Contact Trevori | Customer Care';
    else if (cleanPath === '/collections' || cleanPath.startsWith('/collections/')) {
      const category = cleanPath.split('/')[2];
      const label = category
        ? category.split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(' ')
        : 'Collections';
      title = `${label} | Trevori`;
      description = `Explore ${label.toLowerCase()} from Trevori: contemporary streetwear and refined essentials.`;
    } else if (productRoute) {
      let id = productRoute[1];
      try { id = decodeURIComponent(id); } catch { /* retain the encoded route segment */ }
      activeProduct = products.find((item) => item.id === id || item.handle === id);
      if (activeProduct) {
        canonicalPath = `/products/${encodeURIComponent(activeProduct.handle || activeProduct.id)}`;
      }
      title = activeProduct ? `${activeProduct.seoTitle || activeProduct.name} | Trevori` : 'Shop Trevori | Contemporary Streetwear';
      description = activeProduct?.seoDescription || activeProduct?.fitDescription ||
        'Shop refined streetwear essentials from Trevori, made with considered proportions and tactile fabrics.';
    }
    const canonicalUrl = new URL(canonicalPath, CANONICAL_ORIGIN).toString();

    document.title = title;
    let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!canonical) {
      canonical = document.createElement('link');
      canonical.rel = 'canonical';
      document.head.appendChild(canonical);
    }
    canonical.href = canonicalUrl;
    upsertMeta('property', 'og:url', canonicalUrl);
    upsertMeta('property', 'og:title', title);
    upsertMeta('property', 'og:description', description);
    upsertMeta('name', 'twitter:title', title);
    upsertMeta('name', 'twitter:description', description);
    upsertMeta('name', 'description', description);
    upsertMeta('name', 'robots', privatePath || !knownPublicPath ? 'noindex, nofollow' : 'index, follow');

    const organization = {
      '@type': 'Organization',
      '@id': `${CANONICAL_ORIGIN}/#organization`,
      name: 'Trevori',
      url: `${CANONICAL_ORIGIN}/`,
      logo: `${CANONICAL_ORIGIN}/images/trevori_logo.jpg`,
    };
    const breadcrumbItems = [{ name: 'Home', item: `${CANONICAL_ORIGIN}/` }];
    if (cleanPath.startsWith('/collections/')) {
      breadcrumbItems.push({ name: 'Collections', item: `${CANONICAL_ORIGIN}/collections` });
      breadcrumbItems.push({ name: title.replace(/ \| Trevori$/, ''), item: canonicalUrl });
    } else if (activeProduct) {
      breadcrumbItems.push({ name: 'Collections', item: `${CANONICAL_ORIGIN}/collections` });
      breadcrumbItems.push({ name: activeProduct.name, item: canonicalUrl });
    } else if (cleanPath !== '/' && cleanPath !== '/lookbook') {
      breadcrumbItems.push({ name: title.replace(/ \| Trevori$/, ''), item: canonicalUrl });
    }
    const graph: Record<string, unknown>[] = [
      organization,
      { '@type': 'WebSite', '@id': `${CANONICAL_ORIGIN}/#website`, name: 'Trevori', url: `${CANONICAL_ORIGIN}/`, publisher: { '@id': organization['@id'] } },
      { '@type': 'WebPage', '@id': canonicalUrl, name: title, description, url: canonicalUrl },
      {
        '@type': 'BreadcrumbList',
        itemListElement: breadcrumbItems.map((item, index) => ({
          '@type': 'ListItem', position: index + 1, name: item.name, item: item.item,
        })),
      },
    ];
    if (activeProduct) {
      const imageUrl = activeProduct.images?.primary
        ? new URL(activeProduct.images.primary, CANONICAL_ORIGIN).toString()
        : undefined;
      graph.push({
        '@type': 'Product',
        '@id': `${canonicalUrl}#product`,
        name: activeProduct.name,
        description,
        url: canonicalUrl,
        ...(imageUrl ? { image: [imageUrl] } : {}),
        brand: { '@id': organization['@id'] },
        offers: {
          '@type': 'Offer',
          url: canonicalUrl,
          priceCurrency: 'INR',
          price: Number(activeProduct.priceINR).toFixed(2),
          availability: activeProduct.inStock === false
            ? 'https://schema.org/OutOfStock'
            : 'https://schema.org/InStock',
          itemCondition: 'https://schema.org/NewCondition',
        },
      });
    }
    upsertStructuredData({ '@context': 'https://schema.org', '@graph': graph });
  }, [pathname, products]);

  return null;
}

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

    if (!consumeGoogleOAuthState(hashParams.get('state'))) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      navigate('/login', {
        replace: true,
        state: { authError: 'Google sign-in could not be verified. Please try again.' },
      });
      return;
    }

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
      <CanonicalMetadata />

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
