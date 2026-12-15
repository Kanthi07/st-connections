import React from 'react';
import { View, Text, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '../../shared/theme/ThemeContext';
import PrimaryButton from '../../shared/components/PrimaryButton';

/**
 * Shown when a user opens an email confirmation link so they get a clear
 * "Your email is verified" confirmation instead of jumping straight into the web app.
 */
export default function EmailVerifiedScreen({ onGoToSignIn }) {
  const { theme } = useTheme();

  return (
    <SafeAreaView className="flex-1" style={{ backgroundColor: theme.background }}>
      <View className="flex-1 justify-center items-center px-6">
        <View
          className="w-20 h-20 rounded-full justify-center items-center mb-6"
          style={{ backgroundColor: theme.primary }}
        >
          <Feather name="check" size={40} color="#000" />
        </View>

        <Text className="text-[28px] font-bold text-center mb-3" style={{ color: theme.text }}>
          Your Email is Verified!
        </Text>

        <Text
          className="text-sm text-center leading-6 mb-8 max-w-sm"
          style={{ color: theme.subText }}
        >
          Your account is now confirmed. You can close this page and sign in on the app using your email or username.
        </Text>

        <View className="w-full max-w-sm">
          <PrimaryButton title="Go to Sign In" onPress={onGoToSignIn} />
        </View>

        <TouchableOpacity className="mt-5" onPress={onGoToSignIn}>
          <Text className="text-xs font-semibold" style={{ color: theme.primary }}>
            Return to Login Screen
          </Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}
