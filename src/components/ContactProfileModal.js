import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Icon from '@react-native-vector-icons/ionicons';
import { useTheme } from '../context/ThemeContext';

/**
 * Shared profile editor used by the Contacts screen and the Group Members
 * screen. The parent owns persistence and passes `onSave({ name, phone })`.
 *
 * `phoneEditable` is false for registered app accounts because the account
 * owns its phone number; only the local name/alias can be changed.
 */
const ContactProfileModal = ({
  visible,
  title = 'Edit profile',
  initialName = '',
  initialPhone = '',
  phoneEditable = true,
  saveLabel = 'SAVE CHANGES',
  busy = false,
  onClose,
  onSave,
}) => {
  const { theme, isDark } = useTheme();
  const [name, setName] = useState(initialName);
  const [phone, setPhone] = useState(initialPhone);
  const [error, setError] = useState('');

  useEffect(() => {
    if (visible) {
      setName(initialName || '');
      setPhone(initialPhone || '');
      setError('');
    }
  }, [visible, initialName, initialPhone]);

  const text = theme.text || '#0F172A';
  const muted = theme.subText || (isDark ? '#94A3B8' : '#64748B');
  const surface = theme.card || (isDark ? '#2C2C2C' : '#FFFFFF');
  const border = theme.border || (isDark ? '#334155' : '#DCE5E8');
  const primary = isDark ? '#2DD4BF' : '#099D9F';
  const inputBackground = isDark ? '#1E1E1E' : '#FFFFFF';

  const submit = async () => {
    if (busy) return;

    const trimmedName = name.trim();
    const trimmedPhone = phone.trim();

    if (!trimmedName) {
      setError('Name is required.');
      return;
    }

    if (phoneEditable) {
      const digits = trimmedPhone.replace(/\D/g, '');
      if (digits.length < 7 || digits.length > 20) {
        setError('Enter a valid phone number (7 to 20 digits).');
        return;
      }
    }

    setError('');

    try {
      await onSave({
        name: trimmedName,
        phone: phoneEditable ? trimmedPhone : undefined,
      });
    } catch (failure) {
      setError(failure?.message || 'Could not save changes. Please try again.');
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={busy ? undefined : onClose}
    >
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.overlay}>
          <TouchableOpacity
            accessibilityLabel="Close profile editor"
            activeOpacity={1}
            disabled={busy}
            onPress={onClose}
            style={StyleSheet.absoluteFill}
          />
          <View
            accessibilityViewIsModal
            style={[styles.card, { backgroundColor: surface, borderColor: border }]}
          >
            <View style={styles.header}>
              <View style={[styles.avatar, { backgroundColor: isDark ? '#164E4D' : '#D7F1F0' }]}>
                <Text style={[styles.initial, { color: primary }]}>
                  {String(name || '?').trim().charAt(0).toUpperCase() || '?'}
                </Text>
              </View>
              <Text style={[styles.title, { color: text }]}>{title}</Text>
              <TouchableOpacity
                accessibilityLabel="Close profile editor"
                disabled={busy}
                onPress={onClose}
                style={styles.close}
              >
                <Icon name="close" size={22} color={muted} />
              </TouchableOpacity>
            </View>

            <Text style={[styles.label, { color: muted }]}>NAME</Text>
            <TextInput
              testID="profile-name"
              accessibilityLabel="Contact name"
              value={name}
              onChangeText={setName}
              placeholder="Enter name"
              placeholderTextColor={muted}
              maxLength={150}
              editable={!busy}
              style={[styles.input, { color: text, borderColor: border, backgroundColor: inputBackground }]}
            />

            <Text style={[styles.label, { color: muted }]}>PHONE NUMBER</Text>
            <TextInput
              testID="profile-phone"
              accessibilityLabel="Contact phone number"
              value={phone}
              onChangeText={setPhone}
              placeholder={phoneEditable ? 'Phone number' : 'Managed by the registered account'}
              placeholderTextColor={muted}
              keyboardType="phone-pad"
              maxLength={20}
              editable={!busy && phoneEditable}
              style={[
                styles.input,
                {
                  color: phoneEditable ? text : muted,
                  borderColor: border,
                  backgroundColor: inputBackground,
                  opacity: phoneEditable ? 1 : 0.7,
                },
              ]}
            />
            {!phoneEditable ? (
              <Text style={[styles.hint, { color: muted }]}>
                This person is a registered app user. Their phone number comes from
                their account and cannot be edited here, but the name you save is
                only visible to you.
              </Text>
            ) : null}

            {error ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            ) : null}

            <View style={styles.actions}>
              <TouchableOpacity
                accessibilityRole="button"
                disabled={busy}
                onPress={onClose}
                style={[styles.button, styles.cancel, { borderColor: border }]}
              >
                <Text style={[styles.cancelText, { color: muted }]}>CANCEL</Text>
              </TouchableOpacity>
              <TouchableOpacity
                testID="save-profile"
                accessibilityRole="button"
                disabled={busy}
                onPress={submit}
                style={[
                  styles.button,
                  styles.save,
                  { backgroundColor: isDark ? '#0F766E' : primary, opacity: busy ? 0.7 : 1 },
                ]}
              >
                {busy ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.saveText}>{saveLabel}</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  overlay: {
    flex: 1,
    justifyContent: 'center',
    padding: 20,
    backgroundColor: 'rgba(15,23,42,0.5)',
  },
  card: {
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
    borderWidth: 1,
    borderRadius: 18,
    padding: 20,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 18,
  },
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 11,
  },
  initial: { fontSize: 18, fontWeight: '800' },
  title: { flex: 1, fontSize: 17, fontWeight: '800' },
  close: { padding: 6, minHeight: 40, minWidth: 40, alignItems: 'flex-end', justifyContent: 'center' },
  label: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
    marginBottom: 7,
    marginTop: 4,
  },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 13,
    fontSize: 14,
    marginBottom: 12,
  },
  hint: { fontSize: 11, lineHeight: 17, marginBottom: 10 },
  error: { color: '#DC2626', fontSize: 12, lineHeight: 18, marginBottom: 10 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 6 },
  button: {
    flex: 1,
    minHeight: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cancel: { borderWidth: 1 },
  cancelText: { fontWeight: '800', fontSize: 12 },
  save: {},
  saveText: { color: '#FFFFFF', fontWeight: '800', fontSize: 12 },
});

export default ContactProfileModal;