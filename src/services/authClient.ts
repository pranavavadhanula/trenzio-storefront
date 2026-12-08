/**
 * Browser client for the TREVORI auth / order / admin APIs.
 *
 * Sessions live in HttpOnly cookies set by the server; nothing sensitive is
 * stored in localStorage. Every call includes credentials so the cookie is sent
 * on same-origin requests.
 */

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  phone: string;
  tier: string;
  points: number;
  creditsINR: number;
  joinedDate: string;
  picture?: string;
  authProvider: 'email' | 'google' | 'phone';
  hasPassword?: boolean;
  role: 'customer' | 'admin';
}

export interface AdminOrderItem {
  productId: string;
  name: string;
  size: string;
  color: string;
  quantity: number;
  unitPriceINR: number;
}

export interface AdminOrder {
  id: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  items: AdminOrderItem[];
  couponCode: string;
  subtotalINR: number;
  discountINR: number;
  shippingINR: number;
  totalINR: number;
  currency: string;
  status: string;
  trackingNumber: string;
  shippingAddress: string;
  adminNotes: string;
  createdAt: string;
  updatedAt: string;
  paidAt: string | null;
}

export interface AdminStats {
  summary: {
    total_orders: number;
    pending_orders: number;
    paid_orders: number;
    delivered_orders: number;
    cancelled_orders: number;
    revenue_inr: number;
  };
  customers: number;
  recentOrders: AdminOrder[];
  daily: Array<{ date: string; revenue_inr: number; orders: number }>;
}

export interface AdminCustomer {
  id: string;
  name: string;
  email: string;
  phone: string;
  tier: string;
  creditsINR: number;
  points: number;
  authProvider: string;
  joinedDate: string;
  createdAt: string;
}

export interface BackupSummary {
  id: string;
  label: string | null;
  sizeBytes: number;
  createdAt: string;
  counts?: { users: number; orders: number; sessions: number };
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown } = {}
): Promise<T> {
  const response = await fetch(path, {
    method: options.method || 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const errBody = data as { error?: string; code?: string };
    throw new ApiError(
      errBody?.error || 'Request failed. Please try again.',
      response.status,
      errBody?.code
    );
  }

  return data as T;
}

export const authApi = {
  /* ------------------------------ Customer ----------------------------- */

  async me(): Promise<AuthUser | null> {
    const data = await request<{ user: AuthUser | null }>('/api/auth/me');
    return data.user;
  },

  async register(input: {
    name: string;
    email: string;
    phone: string;
    password: string;
    googleAccessToken?: string;
  }): Promise<AuthUser> {
    const data = await request<{ user: AuthUser }>('/api/auth/register', {
      method: 'POST',
      body: input,
    });
    return data.user;
  },

  async login(email: string, password: string): Promise<AuthUser> {
    const data = await request<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    return data.user;
  },

  async google(accessToken: string): Promise<AuthUser> {
    const data = await request<{ user: AuthUser }>('/api/auth/google', {
      method: 'POST',
      body: { accessToken },
    });
    return data.user;
  },

  async logout(): Promise<void> {
    await request('/api/auth/logout', { method: 'POST' });
  },

  async updateProfile(input: { name: string; phone?: string }): Promise<AuthUser> {
    const data = await request<{ user: AuthUser }>('/api/auth/profile', {
      method: 'PATCH',
      body: input,
    });
    return data.user;
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<{ hasPassword?: boolean }> {
    return request<{ ok: boolean; hasPassword?: boolean }>('/api/auth/password', {
      method: 'POST',
      body: { currentPassword, newPassword },
    });
  },

  async requestPasswordResetOtp(email: string): Promise<{
    ok: boolean;
    email: string;
    expiresInMinutes: number;
    cooldownSeconds: number;
    message: string;
  }> {
    return request('/api/auth/forgot-password', {
      method: 'POST',
      body: { email },
    });
  },

  async resetPasswordWithOtp(input: {
    email: string;
    otp: string;
    newPassword: string;
  }): Promise<{ ok: boolean; email: string; message: string }> {
    return request('/api/auth/reset-password', {
      method: 'POST',
      body: input,
    });
  },

  /* -------------------------------- Admin ------------------------------ */

  async adminMe(): Promise<{ email: string } | null> {
    const data = await request<{ admin: { email: string } | null }>('/api/admin/me');
    return data.admin;
  },

  async adminLogin(email: string, password: string): Promise<{ email: string }> {
    const data = await request<{ admin: { email: string } }>('/api/admin/login', {
      method: 'POST',
      body: { email, password },
    });
    return data.admin;
  },

  async adminLogout(): Promise<void> {
    await request('/api/admin/logout', { method: 'POST' });
  },

  async adminOrders(params: {
    status?: string;
    q?: string;
    limit?: number;
  } = {}): Promise<{ orders: AdminOrder[]; statusCounts: Record<string, number> }> {
    const search = new URLSearchParams();
    if (params.status) search.set('status', params.status);
    if (params.q) search.set('q', params.q);
    if (params.limit) search.set('limit', String(params.limit));
    const suffix = search.toString() ? `?${search.toString()}` : '';
    return request(`/api/admin/orders${suffix}`);
  },

  async adminUpdateOrder(input: {
    id: string;
    status?: string;
    trackingNumber?: string;
    shippingAddress?: string;
    adminNotes?: string;
  }): Promise<AdminOrder> {
    const data = await request<{ order: AdminOrder }>('/api/admin/orders', {
      method: 'PATCH',
      body: input,
    });
    return data.order;
  },

  async adminStats(): Promise<AdminStats> {
    return request('/api/admin/stats');
  },

  async adminCustomers(): Promise<AdminCustomer[]> {
    const data = await request<{ customers: AdminCustomer[] }>('/api/admin/customers');
    return data.customers;
  },

  async adminDesigns(): Promise<any[]> {
    const data = await request<{ designs: any[] }>('/api/admin/designs');
    return data.designs;
  },

  async adminBackups(): Promise<BackupSummary[]> {
    const data = await request<{ backups: BackupSummary[] }>('/api/admin/backups');
    return data.backups;
  },

  async adminCreateBackup(label?: string): Promise<BackupSummary> {
    const data = await request<{ backup: BackupSummary }>('/api/admin/backups', {
      method: 'POST',
      body: { label },
    });
    return data.backup;
  },

  async adminExport(): Promise<Blob> {
    const response = await fetch('/api/admin/export', {
      credentials: 'same-origin',
      cache: 'no-store',
    });

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new ApiError((data as { error?: string })?.error || 'Export failed.', response.status);
    }

    return response.blob();
  },
};
