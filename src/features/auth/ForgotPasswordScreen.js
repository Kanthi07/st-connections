import React, { useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../../shared/theme/ThemeContext';
import InputField from '../../shared/components/InputField';
import PasswordInput from '../../shared/components/PasswordInput';
import PrimaryButton from '../../shared/components/PrimaryButton';
import { resetUserPassword } from '../../state/repositories/userRepository';
import { isSupabaseConfigured } from '../../api/supabase';
import { sendPasswordResetEmail } from '../../api/authApi';

/**
 * MVP Forgot Password screen.
 * Currently updates the local user repository password; replace with
 * Supabase `resetPasswordForEmail` when wiring backend authentication.
 */
export default function ForgotPasswordScreen() {
  const { theme } = useTheme();
  const navigation = useNavigation();

  const [identifier, setIdentifier] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const supabaseEnabled = isSupabaseConfigured();

  const handleResetPassword = async () => {
    if (supabaseEnabled) {
      if (!identifier.trim() || !identifier.includes('@')) {
        setErrorMessage('Please enter the email address for your account.');
        return;
      }

      setErrorMessage('');
      setIsSubmitting(true);
      try {
        await sendPasswordResetEmail(identifier);
        Alert.alert(
          'Reset Email Sent',
          `Check ${identifier.trim()} for a password reset link.`,
          [{ text: 'Back to Sign In', onPress: () => navigation.navigate('Login') }]
        );
        if (Platform.OS === 'web') {
          navigation.navigate('Login');
        }
      } catch (err) {
        console.error('Reset password failed:', err);
        setErrorMessage(err?.message || 'Unable to send reset email. Please try again.');
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    if (!identifier.trim() || !newPassword || !confirmPassword) {
      setErrorMessage('Please fill in your email or username and new password.');
      return;
    }

    if (newPassword.length < 8) {
      setErrorMessage('New password must be at least 8 characters long.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setErrorMessage('Passwords do not match.');
      return;
    }

    setErrorMessage('');
    setIsSubmitting(true);
    try {
      const updated = await resetUserPassword(identifier, newPassword);
      if (!updated) {
        setErrorMessage('No account found with that email or username.');
        return;
      }

      Alert.alert(
        'Password Updated',
        'Your password has been reset. Please sign in with your new password.',
        [{ text: 'Back to Sign In', onPress: () => navigation.navigate('Login') }]
      );
      if (Platform.OS === 'web') {
        navigation.navigate('Login');
      }
    } catch (err) {
      console.error('Reset password failed:', err);
      setErrorMessage('Unable to reset password. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <SafeAreaView className="flex-1" style={{ backgroundColor: theme.background }}>
      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView contentContainerClassName="px-6 pb-8 pt-4" showsVerticalScrollIndicator={false}>
          {/* Header */}
          <View className="flex-row justify-between items-center mb-8">
            <TouchableOpacity
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={() => navigation.goBack()}
            >
              <Feather name="arrow-left" size={24} color={theme.text} />
            </TouchableOpacity>
            <View className="w-8 h-8 justify-center items-center">
              <Text className="text-2xl font-black italic" style={{ color: theme.primary }}>P</Text>
            </View>
            <View className="w-6" />
          </View>

          {/* Title */}
          <View className="mb-8">
            <Text className="text-[28px] font-bold mb-2" style={{ color: theme.text }}>
              Reset Password
            </Text>
            <Text className="text-sm leading-5" style={{ color: theme.subText }}>
              {supabaseEnabled
                ? 'Enter your account email and we will send you a password reset link.'
                : 'Enter your account email or username and set a new password.'}
            </Text>
          </View>

          {/* Form */}
          <View className="mb-4">
            <InputField
              label={supabaseEnabled ? 'Email' : 'Email or Username'}
              placeholder={supabaseEnabled ? 'e.g. arjun@example.com' : 'e.g. arjun@example.com or arjun123'}
              iconName="mail"
              value={identifier}
              onChangeText={setIdentifier}
              autoCapitalize="none"
              keyboardType={supabaseEnabled ? 'email-address' : 'default'}
            />
            {!supabaseEnabled && (
              <>
                <PasswordInput
                  label="New Password"
                  placeholder="At least 8 characters"
                  value={newPassword}
                  onChangeText={setNewPassword}
                />
                <PasswordInput
                  label="Confirm New Password"
                  placeholder="Re-enter new password"
                  value={confirmPassword}
                  onChangeText={setConfirmPassword}
                />
              </>
            )}
          </View>

          {errorMessage ? (
            <Text className="text-[13px] font-semibold text-center mb-4 text-[#FF453A]">
              {errorMessage}
            </Text>
          ) : null}

          <PrimaryButton
            title={
              isSubmitting
                ? (supabaseEnabled ? 'Sending Reset Link...' : 'Updating Password...')
                : (supabaseEnabled ? 'Send Reset Link' : 'Update Password')
            }
            onPress={handleResetPassword}
            disabled={isSubmitting}
          />

          <View className="flex-row justify-center mt-6">
            <Text className="text-sm" style={{ color: theme.subText }}>Remembered your password? </Text>
            <TouchableOpacity onPress={() => navigation.navigate('Login')}>
              <Text className="text-sm font-semibold" style={{ color: theme.primary }}>Sign In</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
