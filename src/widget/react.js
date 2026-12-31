import React, {forwardRef, useEffect, useImperativeHandle, useRef} from 'react';
import {defineStarRating} from './star-rating.js';

defineStarRating();

export const StarRating = forwardRef(function StarRating({
  apiUrl,
  itemId,
  label,
  readOnly = false,
  identityStorage = 'local',
  identityTtlDays = 30,
  onSuccess,
  onError,
  ...props
}, forwardedRef) {
  const ref = useRef(null);
  useImperativeHandle(forwardedRef, () => ref.current, []);

  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    const success = (event) => onSuccess?.(event.detail);
    const error = (event) => onError?.(event.detail);
    node.addEventListener('rating-success', success);
    node.addEventListener('rating-error', error);
    return () => {
      node.removeEventListener('rating-success', success);
      node.removeEventListener('rating-error', error);
    };
  }, [onSuccess, onError]);

  return React.createElement('star-rating', {
    ...props,
    ref,
    'api-url': apiUrl,
    'item-id': itemId,
    label,
    'read-only': readOnly ? '' : undefined,
    'identity-storage': identityStorage,
    'identity-ttl-days': String(identityTtlDays),
  });
});
