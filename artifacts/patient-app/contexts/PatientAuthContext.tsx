import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createContext, useContext, useEffect, useState } from "react";

const TOKEN_KEY = "patient_portal_token";
const EXPIRES_KEY = "patient_portal_expires";
const PATIENT_ID_KEY = "patient_portal_patient_id";
const ORG_ID_KEY = "patient_portal_org_id";

export interface PatientAuthState {
  token: string | null;
  patientId: number | null;
  orgId: number | null;
  expiresAt: string | null;
  isLoading: boolean;
}

interface PatientAuthContextValue {
  auth: PatientAuthState;
  login: (token: string, expiresAt: string, patientId: number, orgId: number) => Promise<void>;
  logout: () => Promise<void>;
  isLoggedIn: boolean;
}

const PatientAuthContext = createContext<PatientAuthContextValue | null>(null);

export function usePatientAuth(): PatientAuthContextValue {
  const ctx = useContext(PatientAuthContext);
  if (!ctx) throw new Error("usePatientAuth must be inside PatientAuthProvider");
  return ctx;
}

export function PatientAuthProvider({ children }: { children: React.ReactNode }) {
  const [auth, setAuth] = useState<PatientAuthState>({
    token: null,
    patientId: null,
    orgId: null,
    expiresAt: null,
    isLoading: true,
  });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [token, expiresAt, patientIdStr, orgIdStr] = await Promise.all([
        AsyncStorage.getItem(TOKEN_KEY),
        AsyncStorage.getItem(EXPIRES_KEY),
        AsyncStorage.getItem(PATIENT_ID_KEY),
        AsyncStorage.getItem(ORG_ID_KEY),
      ]);
      if (cancelled) return;
      const expired = expiresAt ? new Date(expiresAt).getTime() <= Date.now() : true;
      if (token && !expired) {
        setAuth({ token, expiresAt, patientId: Number(patientIdStr) || null, orgId: Number(orgIdStr) || null, isLoading: false });
      } else {
        await AsyncStorage.multiRemove([TOKEN_KEY, EXPIRES_KEY, PATIENT_ID_KEY, ORG_ID_KEY]);
        setAuth({ token: null, expiresAt: null, patientId: null, orgId: null, isLoading: false });
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const login = async (token: string, expiresAt: string, patientId: number, orgId: number) => {
    await AsyncStorage.multiSet([
      [TOKEN_KEY, token],
      [EXPIRES_KEY, expiresAt],
      [PATIENT_ID_KEY, String(patientId)],
      [ORG_ID_KEY, String(orgId)],
    ]);
    setAuth({ token, expiresAt, patientId, orgId, isLoading: false });
  };

  const logout = async () => {
    await AsyncStorage.multiRemove([TOKEN_KEY, EXPIRES_KEY, PATIENT_ID_KEY, ORG_ID_KEY]);
    setAuth({ token: null, expiresAt: null, patientId: null, orgId: null, isLoading: false });
  };

  const isLoggedIn = !!auth.token;

  return (
    <PatientAuthContext.Provider value={{ auth, login, logout, isLoggedIn }}>
      {children}
    </PatientAuthContext.Provider>
  );
}
