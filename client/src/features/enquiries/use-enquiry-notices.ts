import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useToasts } from '@/components/ui/use-toasts';
import { AuthApiError } from '@/features/auth/auth-api';
import { enquiryApi, enquiryKey } from './enquiries-api';

export function useEnquiryNotices(enabled: boolean) {
  const query = useQueryClient();
  const { show } = useToasts();
  const seen = useRef<Set<string> | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const [sound, setSound] = useState(false);
  const feed = useQuery({
    queryKey: [...enquiryKey, 'notices'],
    queryFn: ({ signal }) => enquiryApi.notices(signal),
    enabled,
    retry: false,
    refetchInterval: 5000,
    gcTime: 0,
  });
  const forbidden = feed.error instanceof AuthApiError && feed.error.status === 403;
  useEffect(() => {
    if (!enabled || forbidden || typeof EventSource === 'undefined') return;
    const channel = new EventSource(
      `${import.meta.env.VITE_API_BASE_URL || '/api/v1'}/enquiries/events`,
      { withCredentials: true },
    );
    channel.addEventListener('enquiries-changed', () => {
      void query.invalidateQueries({ queryKey: enquiryKey });
      void query.invalidateQueries({ queryKey: ['current-user'] });
    });
    channel.addEventListener('enquiries-disconnected', () => {
      channel.close();
      void query.invalidateQueries({ queryKey: [...enquiryKey, 'notices'] });
    });
    return () => channel.close();
  }, [enabled, forbidden, query]);
  useEffect(() => {
    if (forbidden) {
      void query.invalidateQueries({ queryKey: ['current-user'] });
      void query.invalidateQueries({ queryKey: ['auth', 'session'] });
    }
    if (enabled && !forbidden) return;
    seen.current = null;
    query.removeQueries({ queryKey: enquiryKey, ...(enabled ? { type: 'inactive' } : {}) });
  }, [enabled, forbidden, query]);
  useEffect(() => {
    if (!enabled || !feed.isSuccess) return;
    const initial = seen.current === null;
    seen.current ??= new Set();
    const arrivals = feed.data.items.filter(
      (notice) => !notice.readAt && !seen.current?.has(notice._id),
    );
    feed.data.items.forEach((notice) => seen.current?.add(notice._id));
    if (initial || !arrivals.length) return;
    show(
      arrivals.length === 1
        ? `${arrivals[0].kind} · ${arrivals[0].enquiryId}`
        : `${arrivals.length} new enquiry notifications.`,
      'success',
    );
    void query.invalidateQueries({ queryKey: [...enquiryKey, 'stats'] });
    void query.invalidateQueries({ queryKey: [...enquiryKey, 'list'] });
    const context = audio.current;
    if (sound && context?.state === 'running') {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 620;
      gain.gain.setValueAtTime(0.06, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.18);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start();
      oscillator.stop(context.currentTime + 0.18);
    }
  }, [enabled, feed.data, feed.isSuccess, query, show, sound]);
  useEffect(
    () => () => {
      void audio.current?.close();
    },
    [],
  );
  async function toggleSound() {
    if (sound) {
      setSound(false);
      return;
    }
    if (typeof AudioContext === 'undefined') return;
    try {
      audio.current ??= new AudioContext();
      await audio.current.resume();
      setSound(true);
    } catch {
      show('Sound is unavailable in this browser.', 'error');
    }
  }
  return { feed, forbidden, sound, toggleSound };
}
