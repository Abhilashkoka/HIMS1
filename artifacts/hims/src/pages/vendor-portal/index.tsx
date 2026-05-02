import { useEffect } from "react";
import { Switch, Route, useLocation } from "wouter";
import { VendorAuthProvider, useVendorAuth } from "@/contexts/VendorAuthContext";
import { VendorLayout } from "@/components/vendor-portal/VendorLayout";
import VendorLogin from "./VendorLogin";
import VendorAcceptInvite from "./VendorAcceptInvite";
import VendorDashboard from "./VendorDashboard";
import VendorPurchaseOrders from "./VendorPurchaseOrders";
import VendorPODetail from "./VendorPODetail";
import VendorQRGenerator from "./VendorQRGenerator";
import VendorDispatchNotes from "./VendorDispatchNotes";
import VendorProfile from "./VendorProfile";

// Mirror of `AuthenticatedLoginRedirect` in App.tsx (Task #394). When a
// vendor who is already signed in revisits `/vendor-portal/login` directly
// (bookmark, back button, deep link), we have to bounce them to the vendor
// dashboard — otherwise the page just shows the sign-in form again, which
// looks broken. `replace: true` keeps the back button from snapping them
// straight back to /vendor-portal/login.
//
// `/vendor-portal/accept-invite` is intentionally NOT redirected here: that
// route creates a brand-new vendor account from an invite token, so we let
// it render even when another vendor session happens to be active.
function AuthenticatedVendorLoginRedirect() {
  const [, setLocation] = useLocation();
  useEffect(() => {
    setLocation("/vendor-portal", { replace: true });
  }, [setLocation]);
  return null;
}

function VendorPortalRoutes() {
  const { isAuthenticated, isLoading } = useVendorAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
          <p className="text-sm text-gray-500">Loading Vendor Portal...</p>
        </div>
      </div>
    );
  }

  return (
    <Switch>
      <Route path="/vendor-portal/login">
        {isAuthenticated ? <AuthenticatedVendorLoginRedirect /> : <VendorLogin />}
      </Route>
      <Route path="/vendor-portal/accept-invite" component={VendorAcceptInvite} />
      <Route>
        {isAuthenticated ? (
          <VendorLayout>
            <Switch>
              <Route path="/vendor-portal" component={VendorDashboard} />
              <Route path="/vendor-portal/purchase-orders" component={VendorPurchaseOrders} />
              <Route path="/vendor-portal/purchase-orders/:poId" component={VendorPODetail} />
              <Route path="/vendor-portal/qr-generator/:poId/:lineItemId" component={VendorQRGenerator} />
              <Route path="/vendor-portal/dispatch-notes" component={VendorDispatchNotes} />
              <Route path="/vendor-portal/profile" component={VendorProfile} />
              <Route>
                <VendorDashboard />
              </Route>
            </Switch>
          </VendorLayout>
        ) : (
          <VendorLogin />
        )}
      </Route>
    </Switch>
  );
}

export default function VendorPortal() {
  return (
    <VendorAuthProvider>
      <VendorPortalRoutes />
    </VendorAuthProvider>
  );
}
