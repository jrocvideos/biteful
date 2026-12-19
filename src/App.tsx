import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom';
import { Header } from './components/Header';
import { Footer } from './components/Footer';
import { CartDrawer } from './components/CartDrawer';
import { SeoManager } from './components/SeoManager';
import { HomePage } from './pages/HomePage';
import { AuthProvider } from './lib/auth';
import { useCart } from './hooks/useCart';

const RestaurantDetail = lazy(() => import('./pages/RestaurantDetail').then((module) => ({ default: module.RestaurantDetail })));
const OrderHistory = lazy(() => import('./pages/OrderHistory').then((module) => ({ default: module.OrderHistory })));
const DriverSignup = lazy(() => import('./pages/DriverSignup').then((module) => ({ default: module.DriverSignup })));
const RestaurantSignup = lazy(() => import('./pages/RestaurantSignup').then((module) => ({ default: module.RestaurantSignup })));
const BusinessSignup = lazy(() => import('./pages/BusinessSignup').then((module) => ({ default: module.BusinessSignup })));
const LoginPage = lazy(() => import('./pages/LoginPage').then((module) => ({ default: module.LoginPage })));
const SignupPage = lazy(() => import('./pages/SignupPage').then((module) => ({ default: module.SignupPage })));
const RestaurantDashboard = lazy(() => import('./pages/RestaurantDashboard').then((module) => ({ default: module.RestaurantDashboard })));
const DriverDashboard = lazy(() => import('./pages/DriverDashboard').then((module) => ({ default: module.DriverDashboard })));
const DriverApp = lazy(() => import('./pages/DriverApp').then((module) => ({ default: module.DriverApp })));
const CGOCommandCenter = lazy(() => import('./pages/CGOCommandCenter').then((module) => ({ default: module.CGOCommandCenter })));
const KDSDownload = lazy(() => import('./pages/KDSDownload').then((module) => ({ default: module.KDSDownload })));
const RestaurantKDS = lazy(() => import('./pages/RestaurantKDS').then((module) => ({ default: module.RestaurantKDS })));
const RestaurantsPage = lazy(() => import('./pages/RestaurantsPage').then((module) => ({ default: module.RestaurantsPage })));
const CheckoutPage = lazy(() => import('./pages/CheckoutPage').then((module) => ({ default: module.CheckoutPage })));
const OrderTracking = lazy(() => import('./pages/OrderTracking').then((module) => ({ default: module.OrderTracking })));
const DriverDownload = lazy(() => import('./pages/DriverDownload').then((module) => ({ default: module.DriverDownload })));
const YolandaDashboard = lazy(() => import('./pages/YolandaDashboard').then((module) => ({ default: module.YolandaDashboard })));
const CTODashboard = lazy(() => import('./pages/CTODashboard').then((module) => ({ default: module.CTODashboard })));
const VancouverFoodDeliveryPage = lazy(() => import('./pages/VancouverFoodDeliveryPage').then((module) => ({ default: module.VancouverFoodDeliveryPage })));
const ShopDeliverPage = lazy(() => import('./pages/ShopDeliverPage').then((module) => ({ default: module.ShopDeliverPage })));
const ShopOrderPage = lazy(() => import('./pages/ShopOrderPage').then((module) => ({ default: module.ShopOrderPage })));
const DriverShoppingPage = lazy(() => import('./pages/DriverShoppingPage').then((module) => ({ default: module.DriverShoppingPage })));

const PageLoading = () => (
  <div className="flex min-h-[50vh] items-center justify-center px-4 text-sm text-muted-foreground" role="status" aria-live="polite">
    Loading page…
  </div>
);

function AppInner() {
  const cart = useCart();
  const location = useLocation();
  const isBiz = location.pathname === '/biz' || location.pathname === '/cgo' || location.pathname === '/cto' || location.pathname.startsWith('/r/') || location.pathname === '/kds' || location.pathname.startsWith('/kds/') || location.pathname === '/driver' || location.pathname.startsWith('/driver/shopping');

  return (
    <div className="min-h-screen bg-background text-foreground">
      <SeoManager />
      {!isBiz && <Header cartCount={cart.itemCount} onCartClick={() => cart.setIsOpen(true)} />}
      <Suspense fallback={<PageLoading />}>
        <Routes>

          <Route path="/" element={<HomePage />} />
          <Route path="/restaurants" element={<RestaurantsPage onAddToCart={cart.addToCart} />} />
          <Route path="/vancouver-food-delivery" element={<VancouverFoodDeliveryPage />} />
          <Route path="/restaurant/:id" element={<RestaurantDetail onAddToCart={cart.addToCart} />} />
          <Route path="/checkout" element={
            <CheckoutPage 
              items={cart.items} 
              total={cart.total} 
              onUpdateQuantity={cart.updateQuantity}
              onRemove={cart.removeFromCart}
              onClearCart={cart.clearCart}
            />
          } />
          <Route path="/order/:id" element={<OrderTracking />} />
          <Route path="/orders" element={<OrderHistory />} />
          <Route path="/shop" element={<ShopDeliverPage />} />
          <Route path="/shop/orders/:id" element={<ShopOrderPage />} />
          <Route path="/driver" element={<DriverApp />} />
          <Route path="/driver/classic" element={<DriverDashboard />} />
          <Route path="/driver/shopping" element={<DriverShoppingPage />} />
          <Route path="/driver/shopping/:id" element={<DriverShoppingPage />} />
          <Route path="/driver/signup" element={<DriverSignup />} />
          <Route path="/business" element={<BusinessSignup />} />
          <Route path="/partner" element={<RestaurantSignup />} />
          <Route path="/restaurant-signup" element={<RestaurantSignup />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignupPage />} />
          <Route path="/restaurant-dashboard" element={<RestaurantDashboard />} />
          <Route path="/r/:slug/orders" element={<RestaurantKDS />} />
          <Route path="/kds" element={<RestaurantKDS />} />
          <Route path="/kds/:slug" element={<RestaurantKDS />} />
          <Route path="/biz" element={<YolandaDashboard />} />
          <Route path="/cgo" element={<CGOCommandCenter />} />
          <Route path="/cto" element={<CTODashboard />} />
          <Route path="/driver-download" element={<DriverDownload />} />
          <Route path="/kds-download" element={<KDSDownload />} />
          
        </Routes>
      </Suspense>
      {!isBiz && <Footer />}
      {!isBiz && <CartDrawer
        isOpen={cart.isOpen}
        onClose={() => cart.setIsOpen(false)}
        items={cart.items}
        onUpdateQuantity={cart.updateQuantity}
        onRemove={cart.removeFromCart}
        total={cart.total}
      />}
    </div>
  );
}

function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <AppInner />
      </BrowserRouter>
    </AuthProvider>
  );
}

// Restaurants sign in to the kitchen screen app with their own PIN. The old open test pages showed any restaurant's screen.
export default App;
// force rebuild Wed  8 Jul 2026 18:42:55 PDT
