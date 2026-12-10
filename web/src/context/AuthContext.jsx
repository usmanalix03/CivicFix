import { createContext, useContext, useState } from 'react';

const AuthContext = createContext();

function readStoredUser() {
  const storedUser = localStorage.getItem('civic_user');
  const storedToken = localStorage.getItem('civic_token');
  if (!storedUser || !storedToken) return null;
  try {
    return JSON.parse(storedUser);
  } catch {
    localStorage.removeItem('civic_user');
    localStorage.removeItem('civic_token');
    return null;
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(readStoredUser);

  const login = (userData, token) => {
    localStorage.setItem('civic_user', JSON.stringify(userData));
    localStorage.setItem('civic_token', token);
    setUser(userData);
  };

  const logout = () => {
    localStorage.removeItem('civic_user');
    localStorage.removeItem('civic_token');
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, login, logout, isInitialized: true }}>
      {children}
    </AuthContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(AuthContext);
