import { useEffect, useState } from 'react';

// Custom hook to sync data across components and pages
export function useDataSync() {
  const [syncKey, setSyncKey] = useState(0);

  useEffect(() => {
    // Listen for storage changes from other tabs/windows
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'patient_data') {
        setSyncKey(prev => prev + 1);
      }
    };

    window.addEventListener('storage', handleStorageChange);

    // Listen for custom events within the same tab
    const handleDataChange = () => {
      setSyncKey(prev => prev + 1);
    };

    window.addEventListener('dataChanged', handleDataChange);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('dataChanged', handleDataChange);
    };
  }, []);

  return syncKey;
}

// Helper function to trigger data sync
export function triggerDataSync() {
  window.dispatchEvent(new CustomEvent('dataChanged'));
}
