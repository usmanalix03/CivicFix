import axios from 'axios';

export const apiClient = axios.create({
  // Vite uses import.meta.env for environment variables
  baseURL: import.meta.env.VITE_API_URL || 'http://localhost:5000/api',
});

// Intercept requests to attach the auth token
apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem('civic_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Only clear session on actual token/account invalidation — never on inline
// form validation 401s (e.g. wrong current password, wrong deletion OTP/email).
apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error.response?.status;
    const code = error.response?.data?.code;
    const isSessionInvalid =
      (status === 401 && code === 'TOKEN_INVALID') ||
      (status === 403 && code === 'ACCOUNT_INACTIVE');

    if (isSessionInvalid) {
      localStorage.removeItem('civic_token');
      localStorage.removeItem('civic_user');

      if (window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  },
);
