// AUTO-GENERATED INDEX — re-run `bash artifacts/api-server/scripts/regen-manifest-index.sh`
// after adding or removing a *.manifest.ts file in this directory.
// This static index is required so the bundler (esbuild) includes the
// manifest files in the production build. Runtime fs scanning will not work.

import type { RbacManifest } from "../auto-register";

import admin from "./admin.manifest";
import ambulance from "./ambulance.manifest";
import billing from "./billing.manifest";
import dashboard from "./dashboard.manifest";
import finance from "./finance.manifest";
import hr from "./hr.manifest";
import inventory from "./inventory.manifest";
import ipd from "./ipd.manifest";
import lab from "./lab.manifest";
import opd from "./opd.manifest";
import pharmacy from "./pharmacy.manifest";
import physio from "./physio.manifest";
import procedures from "./procedures.manifest";
import radiology from "./radiology.manifest";
import referral from "./referral.manifest";
import vc from "./vc.manifest";

export const ALL_MANIFESTS: RbacManifest[] = [
  admin,
  ambulance,
  billing,
  dashboard,
  finance,
  hr,
  inventory,
  ipd,
  lab,
  opd,
  pharmacy,
  physio,
  procedures,
  radiology,
  referral,
  vc,
];
