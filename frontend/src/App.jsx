import React, { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { ToastContainer, toast } from 'react-toastify';
import api from './api/axios';
import { flushOfflineCollections } from './utils/offlineSync';
import LoadingSpinner from './components/LoadingSpinner';
import ProtectedRoute from './components/ProtectedRoute';
import 'react-toastify/dist/ReactToastify.css';

// --- 1. LOGIN & DASHBOARDS (Lazy-loaded route chunks) ---
const Login = lazy(() => import('./pages/Login'));
const BossDashboard = lazy(() => import('./pages/BossDashboard'));
const AdminDashboard = lazy(() => import('./pages/AdminDashboard'));
const ManagerDashboard = lazy(() => import('./pages/ManagerDashboard'));
const WarehouseDashboard = lazy(() => import('./pages/WarehouseDashboard'));
const WarehouseHome = lazy(() => import('./pages/WarehouseHome'));
const SalesmanHome = lazy(() => import('./pages/SalesmanHome'));

// --- 2. FEATURE PAGES (Lazy-loaded route chunks) ---
const EODReport = lazy(() => import('./pages/EODReport'));
const QuotationList = lazy(() => import('./pages/QuotationList'));
const CollectionForm = lazy(() => import('./pages/CollectionForm'));
const CreateQuotation = lazy(() => import('./pages/CreateQuotation'));
const NewOrder = lazy(() => import('./pages/NewOrder'));
const OrderList = lazy(() => import('./pages/OrderList'));
const AddRetailer = lazy(() => import('./pages/AddRetailer'));
const RetailerList = lazy(() => import('./pages/RetailerList'));
const AddProduct = lazy(() => import('./pages/AddProduct'));
const ShopProfile = lazy(() => import('./pages/ShopProfile'));
const OrderPipeline = lazy(() => import('./pages/OrderPipeline'));
const SupplierManager = lazy(() => import('./pages/SupplierManager'));
const DeliveryList = lazy(() => import('./pages/DeliveryList'));
const IncentivePage = lazy(() => import('./pages/IncentivePage'));
const ProjectSalesPage = lazy(() => import('./pages/ProjectSalesPage'));
const EstimateList = lazy(() => import('./pages/EstimateList'));
const PurchaseOrderForm = lazy(() => import('./pages/PurchaseOrderForm'));
const BeatPlanner = lazy(() => import('./pages/BeatPlanner'));
const CreditAgingPage = lazy(() => import('./pages/CreditAgingPage'));
const VyaparSyncConsole = lazy(() => import('./pages/VyaparSyncConsole'));
const RateSheetManager = lazy(() => import('./pages/RateSheetManager'));
const TradeSchemeManager = lazy(() => import('./pages/TradeSchemeManager'));
const BatchExpiryManager = lazy(() => import('./pages/BatchExpiryManager'));
const StockTransferManager = lazy(() => import('./pages/StockTransferManager'));
const ReturnRMAManager = lazy(() => import('./pages/ReturnRMAManager'));
const QuickPosInvoice = lazy(() => import('./pages/QuickPosInvoice'));
const GstFilingConsole = lazy(() => import('./pages/GstFilingConsole'));
const RetailerPortal = lazy(() => import('./pages/RetailerPortal'));
const ClaimSettlementConsole = lazy(() => import('./pages/ClaimSettlementConsole'));
const LoyaltyManager = lazy(() => import('./pages/LoyaltyManager'));

function App() {
  useEffect(() => {
    const syncOfflineData = async () => {
      if (!navigator.onLine) return;
      const result = await flushOfflineCollections(api);
      if (result.attempted > 0) {
        if (result.failed === 0) {
          toast.success(`Synced ${result.synced} offline collection(s) safely.`);
        } else if (result.synced > 0) {
          toast.warning(`Synced ${result.synced}/${result.attempted} offline collections; ${result.failed} will retry.`);
        } else {
          toast.error(`Failed to sync ${result.failed} offline collection(s); queued for retry.`);
        }
      }
    };

    syncOfflineData();
    window.addEventListener('online', syncOfflineData);
    return () => window.removeEventListener('online', syncOfflineData);
  }, []);

  return (
    <Router>
      <ToastContainer position="top-center" autoClose={3000} />

      <Suspense fallback={<LoadingSpinner message="Loading workspace..." />}>
        <Routes>
          <Route path="/" element={<Login />} />

          {/* --- DASHBOARDS --- */}
          <Route path="/boss" element={<ProtectedRoute allowedRoles={['Boss', 'Admin']}><BossDashboard /></ProtectedRoute>} />
          <Route path="/admin" element={<ProtectedRoute allowedRoles={['Admin']}><AdminDashboard /></ProtectedRoute>} />
          <Route path="/manager" element={<ProtectedRoute allowedRoles={['Manager', 'Boss', 'Admin']}><ManagerDashboard /></ProtectedRoute>} />
          <Route path="/sales" element={<ProtectedRoute allowedRoles={['Salesman']}><SalesmanHome /></ProtectedRoute>} />

          {/* --- WAREHOUSE & INVENTORY --- */}
          <Route path="/warehouse" element={
            <ProtectedRoute allowedRoles={['Warehouse', 'Boss', 'Manager', 'Admin']}>
              <WarehouseDashboard />
            </ProtectedRoute>
          } />

          <Route path="/inventory" element={
            <ProtectedRoute allowedRoles={['Warehouse', 'Boss', 'Manager', 'Salesman', 'Admin']}>
              <WarehouseHome />
            </ProtectedRoute>
          } />

          <Route path="/products/new" element={
            <ProtectedRoute allowedRoles={['Warehouse', 'Boss', 'Manager', 'Admin']}>
              <AddProduct />
            </ProtectedRoute>
          } />

          <Route path="/suppliers" element={
            <ProtectedRoute allowedRoles={['Manager', 'Boss', 'Admin', 'Warehouse']}>
              <SupplierManager />
            </ProtectedRoute>
          } />

          {/* --- SALES FEATURES --- */}
          <Route path="/collection" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Admin', 'Manager', 'Boss']}>
              <CollectionForm />
            </ProtectedRoute>
          } />

          <Route path="/quotations" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Manager', 'Boss', 'Admin']}>
              <QuotationList />
            </ProtectedRoute>
          } />

          <Route path="/quotations/new" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Manager', 'Boss', 'Admin']}>
              <CreateQuotation />
            </ProtectedRoute>
          } />

          <Route path="/orders/new" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Boss', 'Manager', 'Admin']}>
              <NewOrder />
            </ProtectedRoute>
          } />

          <Route path="/orders" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Boss', 'Manager', 'Warehouse', 'Admin']}>
              <OrderList />
            </ProtectedRoute>
          } />

          <Route path="/retailers/new" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Manager', 'Boss', 'Admin']}>
              <AddRetailer />
            </ProtectedRoute>
          } />

          <Route path="/retailers" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Manager', 'Boss', 'Admin']}>
              <RetailerList />
            </ProtectedRoute>
          } />

          <Route path="/retailers/:id" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Manager', 'Boss', 'Admin']}>
              <ShopProfile />
            </ProtectedRoute>
          } />

          <Route path="/order-pipeline" element={
            <ProtectedRoute allowedRoles={['Manager', 'Boss', 'Admin', 'Warehouse']}>
              <OrderPipeline />
            </ProtectedRoute>
          } />

          <Route path="/eod-report" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Manager', 'Boss', 'Admin', 'Warehouse']}>
              <EODReport />
            </ProtectedRoute>
          } />

          <Route path="/delivery" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Manager', 'Boss', 'Admin', 'Warehouse']}>
              <DeliveryList />
            </ProtectedRoute>
          } />

          <Route path="/incentives" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Manager', 'Boss', 'Admin']}>
              <IncentivePage />
            </ProtectedRoute>
          } />

          <Route path="/project-orders" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Manager', 'Boss', 'Admin']}>
              <ProjectSalesPage />
            </ProtectedRoute>
          } />

          <Route path="/estimates" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Manager', 'Boss', 'Admin']}>
              <EstimateList />
            </ProtectedRoute>
          } />

          <Route path="/purchase-orders/new" element={
            <ProtectedRoute allowedRoles={['Manager', 'Boss', 'Admin', 'Warehouse']}>
              <PurchaseOrderForm />
            </ProtectedRoute>
          } />

          <Route path="/beats" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Manager', 'Boss', 'Admin']}>
              <BeatPlanner />
            </ProtectedRoute>
          } />

          <Route path="/credit-aging" element={
            <ProtectedRoute allowedRoles={['Manager', 'Boss', 'Admin']}>
              <CreditAgingPage />
            </ProtectedRoute>
          } />

          <Route path="/vyapar-sync" element={
            <ProtectedRoute allowedRoles={['Admin', 'Boss', 'Manager']}>
              <VyaparSyncConsole />
            </ProtectedRoute>
          } />

          <Route path="/rate-sheets" element={
            <ProtectedRoute allowedRoles={['Admin', 'Boss', 'Manager']}>
              <RateSheetManager />
            </ProtectedRoute>
          } />

          <Route path="/schemes" element={
            <ProtectedRoute allowedRoles={['Admin', 'Boss', 'Manager']}>
              <TradeSchemeManager />
            </ProtectedRoute>
          } />

          <Route path="/wms/batches" element={
            <ProtectedRoute allowedRoles={['Warehouse', 'Manager', 'Boss', 'Admin']}>
              <BatchExpiryManager />
            </ProtectedRoute>
          } />

          <Route path="/wms/transfers" element={
            <ProtectedRoute allowedRoles={['Warehouse', 'Manager', 'Boss', 'Admin']}>
              <StockTransferManager />
            </ProtectedRoute>
          } />

          <Route path="/returns" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Warehouse', 'Manager', 'Boss', 'Admin']}>
              <ReturnRMAManager />
            </ProtectedRoute>
          } />

          <Route path="/pos" element={
            <ProtectedRoute allowedRoles={['Salesman', 'Manager', 'Boss', 'Admin']}>
              <QuickPosInvoice />
            </ProtectedRoute>
          } />

          <Route path="/gst-reports" element={
            <ProtectedRoute allowedRoles={['Admin', 'Boss', 'Manager']}>
              <GstFilingConsole />
            </ProtectedRoute>
          } />

          <Route path="/portal" element={
            <ProtectedRoute allowedRoles={['Retailer']}>
              <RetailerPortal />
            </ProtectedRoute>
          } />

          <Route path="/claims" element={
            <ProtectedRoute allowedRoles={['Admin', 'Boss', 'Manager']}>
              <ClaimSettlementConsole />
            </ProtectedRoute>
          } />

          <Route path="/loyalty" element={
            <ProtectedRoute allowedRoles={['Admin', 'Boss', 'Manager']}>
              <LoyaltyManager />
            </ProtectedRoute>
          } />

          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </Suspense>
    </Router>
  );
}

export default App;