import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, logout, session } from './api';

const AuthContext = createContext(null);

// Fast start: the last known profile is shown immediately from secure storage,
// and the server check runs in the background. No blank screen while a sleeping
// server wakes up; if the session turns out to have ended, the app returns to login.
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  const [offline, setOffline] = useState(false);
  const [paused, setPaused] = useState(null); // message while the college has paused the service

  useEffect(() => {
    session.onEnded(() => setUser(null));
    session.onPaused((message) => setPaused(message || 'This service is paused.'));
    (async () => {
      const { hasSession, profile } = await session.load().catch(() => ({ hasSession: false, profile: null }));
      if (hasSession && profile) setUser(profile);
      // In a browser there is no cached profile: wait for /me rather than flash the login screen.
      if (!(hasSession && !profile)) setReady(true);
      if (!hasSession) return;
      try {
        const data = await api('GET', '/me');
        setUser(data.user);
        setOffline(false);
        setPaused(null);
        session.saveProfile(data.user).catch(() => {});
      } catch (e) {
        if (e.code === 'service_paused') return;
        if (e.status === 401 || e.status === 403) setUser(null);
        else setOffline(true); // keep the cached profile; screens retry on their own
      } finally {
        setReady(true);
      }
    })();
  }, []);

  const signIn = useCallback(async (data) => {
    await session.save(data, data.user);
    setUser(data.user);
  }, []);

  const signOut = useCallback(async () => {
    await logout();
    setUser(null);
  }, []);

  const refresh = useCallback(async () => {
    const data = await api('GET', '/me');
    setPaused(null);
    setUser(data.user);
    session.saveProfile(data.user).catch(() => {});
    return data.user;
  }, []);

  const value = useMemo(() => ({ user, ready, offline, paused, signIn, signOut, refresh, setUser }), [user, ready, offline, paused, signIn, signOut, refresh]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);

// Only decides which screens to show. The server checks every admin request itself.
export const isAdmin = (user) => Boolean(user && user.isAdmin === true);
export const isStaff = (user) => Boolean(user && (user.isAdmin === true || user.isOwner === true || user.isStaff === true));
