import { useEffect, useState } from 'react';
import { api } from '../api';

// Unread notification count, refreshed every 30 seconds. Shared by the desktop
// sidebar and the phone top bar.
export default function useUnreadCount() {
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    async function load() {
      try {
        const data = await api.getNotifications(30);
        setUnreadCount(data.unreadCount ?? 0);
      } catch (err) {
        // Silent fail — don't break the UI if notifications fail
      }
    }
    load();
    // Not while the app is in the background (it woke the phone's radio
    // every 30 seconds for nothing); catches up when it's back
    const interval = setInterval(() => { if (!document.hidden) load(); }, 30000);
    const onShow = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', onShow); };
  }, []);

  return unreadCount;
}
