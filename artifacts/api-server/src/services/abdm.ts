export interface GenerateOtpRequest {
  aadhaar: string;
}

export interface GenerateOtpResponse {
  txnId: string;
  message: string;
}

export interface VerifyOtpRequest {
  txnId: string;
  otp: string;
}

export interface VerifyOtpResponse {
  txnId: string;
  message: string;
}

export interface CreateHealthIdRequest {
  txnId: string;
}

export interface CreateHealthIdResponse {
  healthIdNumber: string;
  healthId: string;
  name: string;
  message: string;
}

function generateMockAbhaNumber(): string {
  const part1 = String(Math.floor(10 + Math.random() * 90));
  const part2 = String(Math.floor(1000 + Math.random() * 9000));
  const part3 = String(Math.floor(1000 + Math.random() * 9000));
  const part4 = String(Math.floor(1000 + Math.random() * 9000));
  return `${part1}-${part2}-${part3}-${part4}`;
}

function generateMockTxnId(): string {
  return "txn-" + Math.random().toString(36).substring(2, 15) + "-" + Date.now().toString(36);
}

const mockTxnStore = new Map<string, { aadhaar: string; verified: boolean }>();

async function mockGenerateAadhaarOtp(req: GenerateOtpRequest): Promise<GenerateOtpResponse> {
  const txnId = generateMockTxnId();
  mockTxnStore.set(txnId, { aadhaar: req.aadhaar, verified: false });
  return {
    txnId,
    message: "OTP sent to Aadhaar-linked mobile number",
  };
}

async function mockVerifyAadhaarOtp(req: VerifyOtpRequest): Promise<VerifyOtpResponse> {
  const txn = mockTxnStore.get(req.txnId);
  if (!txn) {
    throw new Error("Invalid or expired transaction ID");
  }
  if (req.otp.length !== 6 || !/^\d{6}$/.test(req.otp)) {
    throw new Error("Invalid OTP format. Must be 6 digits.");
  }
  txn.verified = true;
  mockTxnStore.set(req.txnId, txn);
  return {
    txnId: req.txnId,
    message: "OTP verified successfully",
  };
}

async function mockCreateHealthId(req: CreateHealthIdRequest): Promise<CreateHealthIdResponse> {
  const txn = mockTxnStore.get(req.txnId);
  if (!txn) {
    throw new Error("Invalid or expired transaction ID");
  }
  if (!txn.verified) {
    throw new Error("Aadhaar OTP not verified. Please verify OTP first.");
  }
  const healthIdNumber = generateMockAbhaNumber();
  mockTxnStore.delete(req.txnId);
  return {
    healthIdNumber,
    healthId: healthIdNumber,
    name: "Patient",
    message: "ABHA ID created successfully",
  };
}

export interface AbdmService {
  generateAadhaarOtp(req: GenerateOtpRequest): Promise<GenerateOtpResponse>;
  verifyAadhaarOtp(req: VerifyOtpRequest): Promise<VerifyOtpResponse>;
  createHealthId(req: CreateHealthIdRequest): Promise<CreateHealthIdResponse>;
}

const mockService: AbdmService = {
  generateAadhaarOtp: mockGenerateAadhaarOtp,
  verifyAadhaarOtp: mockVerifyAadhaarOtp,
  createHealthId: mockCreateHealthId,
};

export function getAbdmService(): AbdmService {
  const mode = process.env.ABDM_MODE || "mock";
  switch (mode) {
    case "mock":
      return mockService;
    case "sandbox":
    case "production":
      throw new Error(`ABDM mode '${mode}' is not yet implemented. Set ABDM_MODE=mock or remove it.`);
    default:
      return mockService;
  }
}
