import React from 'react';
import { Pressable, View } from 'react-native';
import { Star } from 'lucide-react-native';
import { colors } from '@/theme';

const LABELS = ['', 'Poor', 'Needs work', 'Okay', 'Good', 'Excellent'];

/** Five stars. Pass onChange to make them tappable. */
export function Stars({ value, size = 20, onChange }: { value: number; size?: number; onChange?: (v: number) => void }) {
  return (
    <View style={{ flexDirection: 'row', gap: onChange ? 6 : 2 }} accessibilityRole={onChange ? 'radiogroup' : 'image'} accessibilityLabel={`${value} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => {
        const icon = <Star size={size} color={n <= value ? colors.warning : colors.borderDark} fill={n <= value ? colors.warning : 'transparent'} strokeWidth={1.8} />;
        return onChange ? (
          <Pressable
            key={n}
            onPress={() => onChange(n)}
            accessibilityRole="radio"
            accessibilityState={{ checked: n === value }}
            accessibilityLabel={`${n} star${n > 1 ? 's' : ''}, ${LABELS[n]}`}
            hitSlop={6}
            style={{ padding: 4 }}
          >
            {icon}
          </Pressable>
        ) : (
          <View key={n}>{icon}</View>
        );
      })}
    </View>
  );
}

export function ratingLabel(n: number) {
  return LABELS[n] ?? '';
}
