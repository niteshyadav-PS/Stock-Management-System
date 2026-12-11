import React, { Suspense, lazy } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext";
import Layout from "./components/Layout";
import Login from "./pages/Login";
import OfflineBanner from "./components/OfflineBanner";

const MasterList = lazy(() => import("./pages/MasterList"));
const InwardEntry = lazy(() => import("./pages/InwardEntry"));
const OutwardEntry = lazy(() => import("./pages/OutwardEntry"));
const PriceEntry = lazy(() => import("./pages/PriceEntry"));
const StockOverview = lazy(() => import("./pages/StockOverview"));
const Users = lazy(() => import("./pages/Users"));
const Reports = lazy(() => import("./pages/Reports"));
const PurchaseRequest = lazy(() => import("./pages/PurchaseRequest"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const PoMatching = lazy(() => import("./pages/PoMatching"));
const PurchaseOrders = lazy(() => import("./pages/PurchaseOrders"));
const JobOrder = lazy(() => import("./pages/JobOrder"));
const VendorQc = lazy(() => import("./pages/VendorQc"));
const VendorDashboard = lazy(() => import("./pages/VendorDashboard"));
const JobOrderDashboard = lazy(() => import("./pages/JobOrderDashboard"));
const VendorMaster = lazy(() => import("./pages/VendorMaster"));
const InwardVendorMaster = lazy(() => import("./pages/InwardVendorMaster"));
const JobOrderReport = lazy(() => import("./pages/JobOrderReport"));
const EmbedLiveStock = lazy(() => import("./pages/EmbedLiveStock"));

const ROLE_ACCESS = {
  dashboard: ["admin", "store", "store_manager", "purchase", "vendor"],
  master: ["admin", "purchase", "viewer"],
  vendorMaster: ["admin", "purchase"],
  inwardVendorMaster: ["admin", "purchase"],
  inward: ["admin", "store", "store_manager"],
  outward: ["admin", "store", "store_manager"],
  price: ["admin", "purchase"],
  stock: ["admin", "purchase", "store", "store_manager", "viewer", "accounts"],
  users: ["admin"],
  reports: ["admin", "purchase", "store", "store_manager", "viewer", "accounts"],
  purchaseRequests: ["admin", "store", "store_manager", "viewer"],
  purchaseOrders: ["admin", "purchase"],
  poMatching: ["admin", "purchase", "store", "store_manager"],
  jobOrders: ["admin", "store_manager", "store", "viewer", "purchase", "vendor", "quality"],
  jobOrderDashboard: ["admin", "store_manager", "store", "viewer", "purchase", "quality"],
  jobOrderReport: ["admin", "store_manager", "store", "viewer", "purchase", "quality"],
};

function getDefaultPath(role) {
  switch (role) {
    case "admin":
      return "/dashboard/admin";
    case "purchase":
      return "/dashboard/purchase";
    case "store":
    case "store_manager":
      return "/dashboard/store";
    case "accounts":
    case "viewer":
      return "/stock";
    case "vendor":
      return "/dashboard/vendor";
    case "quality":
      return "/job-orders";
    default:
      return "/stock";
  }
}

function ProtectedRoute({ page, children }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  const allowed = ROLE_ACCESS[page] || [];
  if (!allowed.includes(user.role)) {
    return <Navigate to={getDefaultPath(user.role)} replace />;
  }
  return children;
}

function JobOrderGate({ jobType = "powder_coating" }) {
  const { user } = useAuth();
  if (user?.role === "vendor") return <VendorQc />;
  if (user?.role === "quality") {
    return <VendorQc key={jobType} jobType={jobType} />;
  }
  return <JobOrder jobType={jobType} />;
}

function PageFallback() {
  return (
    <p style={{ padding: 24, color: "var(--text-3)", fontSize: 13 }}>
      Loading…
    </p>
  );
}

function AppRoutes() {
  const { user } = useAuth();
  const defaultPath = user ? getDefaultPath(user.role) : "/login";
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route
          path="/login"
          element={user ? <Navigate to={defaultPath} replace /> : <Login />}
        />
        <Route path="/embed/stock" element={<EmbedLiveStock />} />
        <Route element={<Layout />}>
          <Route
            path="/dashboard/admin"
            element={
              <ProtectedRoute page="dashboard">
                <Dashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/store"
            element={
              <ProtectedRoute page="dashboard">
                <Dashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/purchase"
            element={
              <ProtectedRoute page="dashboard">
                <Dashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/dashboard/vendor"
            element={
              <ProtectedRoute page="dashboard">
                <VendorDashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/master"
            element={
              <ProtectedRoute page="master">
                <MasterList />
              </ProtectedRoute>
            }
          />
          <Route
            path="/vendor-master"
            element={
              <ProtectedRoute page="vendorMaster">
                <VendorMaster />
              </ProtectedRoute>
            }
          />
          <Route
            path="/inward-vendor-master"
            element={
              <ProtectedRoute page="inwardVendorMaster">
                <InwardVendorMaster />
              </ProtectedRoute>
            }
          />
          <Route
            path="/inward"
            element={
              <ProtectedRoute page="inward">
                <InwardEntry />
              </ProtectedRoute>
            }
          />
          <Route
            path="/outward"
            element={
              <ProtectedRoute page="outward">
                <OutwardEntry />
              </ProtectedRoute>
            }
          />
          <Route
            path="/price"
            element={
              <ProtectedRoute page="price">
                <PriceEntry />
              </ProtectedRoute>
            }
          />
          <Route
            path="/stock"
            element={
              <ProtectedRoute page="stock">
                <StockOverview />
              </ProtectedRoute>
            }
          />
          <Route
            path="/users"
            element={
              <ProtectedRoute page="users">
                <Users />
              </ProtectedRoute>
            }
          />
          <Route
            path="/reports"
            element={
              <ProtectedRoute page="reports">
                <Reports />
              </ProtectedRoute>
            }
          />
          <Route
            path="/purchase-requests"
            element={
              <ProtectedRoute page="purchaseRequests">
                <PurchaseRequest />
              </ProtectedRoute>
            }
          />
          <Route
            path="/purchase-orders"
            element={
              <ProtectedRoute page="purchaseOrders">
                <PurchaseOrders />
              </ProtectedRoute>
            }
          />
          <Route
            path="/po-matching"
            element={
              <ProtectedRoute page="poMatching">
                <PoMatching />
              </ProtectedRoute>
            }
          />
          <Route
            path="/job-orders/dashboard"
            element={
              <ProtectedRoute page="jobOrderDashboard">
                <JobOrderDashboard />
              </ProtectedRoute>
            }
          />
          <Route
            path="/job-orders/report"
            element={
              <ProtectedRoute page="jobOrderReport">
                <JobOrderReport />
              </ProtectedRoute>
            }
          />
          <Route
            path="/job-orders"
            element={
              <ProtectedRoute page="jobOrders">
                <JobOrderGate jobType="powder_coating" />
              </ProtectedRoute>
            }
          />
          <Route
            path="/job-orders/fabrication"
            element={
              <ProtectedRoute page="jobOrders">
                <JobOrderGate jobType="fabrication" />
              </ProtectedRoute>
            }
          />
        </Route>
        <Route path="*" element={<Navigate to={defaultPath} replace />} />
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <OfflineBanner />
      <AppRoutes />
    </AuthProvider>
  );
}
