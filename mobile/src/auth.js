import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, session } from './api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        await session.load();
        if (session.token) {
          const data = await api('GET', '/me');
          setUser(data.user);
        }
      } catch {
        await session.clear();
      } finally {
        setReady(true);
      }
    })();
  }, []);

  const signIn = useCallback(async (token, nextUser) => {
    await session.save(token);
    setUser(nextUser);
  }, []);

  const signOut = useCallback(async () => {
    await session.clear();
    setUser(null);
  }, []);

  const refresh = useCallback(async () => {
    const data = await api('GET', '/me');
    setUser(data.user);
    return data.user;
  }, []);

  const value = useMemo(() => ({ user, ready, signIn, signOut, refresh }), [user, ready, signIn, signOut, refresh]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}

// Only decides which screens to show. The server checks every admin request itself.
export const isAdmin = (user) => Boolean(user && user.isAdmin === true);
