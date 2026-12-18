import { useState, useCallback } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { useAuthStore } from '../../state/stores/authStore';
import { teamService } from '../../services/teamService';

/**
 * Loads the current user's pending team invitation count whenever a screen gains focus.
 */
export function usePendingInvitesCount() {
  const userId = useAuthStore((state) => state.accountData?.id || null);
  const [count, setCount] = useState(0);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      if (!userId) {
        setCount(0);
        return () => { active = false; };
      }

      teamService
        .getPendingInvites(userId)
        .then((invites) => {
          if (active) setCount(Array.isArray(invites) ? invites.length : 0);
        })
        .catch(() => {
          if (active) setCount(0);
        });

      return () => {
        active = false;
      };
    }, [userId])
  );

  return count;
}
