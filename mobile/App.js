import React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider, isAdmin, useAuth } from './src/auth';
import { LoginScreen, RegisterScreen, ForgotScreen, ResetScreen } from './src/screens/auth';
import { HomeScreen, ReferScreen, CoursesScreen, FeesScreen, ProfileScreen } from './src/screens/main';
import { AdminScreen } from './src/screens/admin';
import { colors } from './src/ui';

const AuthStack = createNativeStackNavigator();
const Tabs = createBottomTabNavigator();

const headerStyle = { headerTintColor: colors.brandInk, headerStyle: { backgroundColor: colors.surface }, headerTitleStyle: { fontWeight: '700' } };

function AuthFlow() {
  return (
    <AuthStack.Navigator screenOptions={headerStyle}>
      <AuthStack.Screen name="Login" component={LoginScreen} options={{ title: 'Rahini Student Portal' }} />
      <AuthStack.Screen name="Register" component={RegisterScreen} options={{ title: 'Register' }} />
      <AuthStack.Screen name="Forgot" component={ForgotScreen} options={{ title: 'Forgot password' }} />
      <AuthStack.Screen name="Reset" component={ResetScreen} options={{ title: 'Reset password' }} />
    </AuthStack.Navigator>
  );
}

function MainTabs({ admin }) {
  return (
    <Tabs.Navigator
      screenOptions={{
        ...headerStyle,
        tabBarActiveTintColor: colors.brand,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.line }
      }}
    >
      {admin ? <Tabs.Screen name="Admin" component={AdminScreen} options={{ title: 'Admin' }} /> : null}
      <Tabs.Screen name="Home" component={HomeScreen} />
      {admin ? null : <Tabs.Screen name="Refer" component={ReferScreen} options={{ title: 'Refer a friend' }} />}
      <Tabs.Screen name="Courses" component={CoursesScreen} />
      {admin ? null : <Tabs.Screen name="Fees" component={FeesScreen} />}
      <Tabs.Screen name="Profile" component={ProfileScreen} />
    </Tabs.Navigator>
  );
}

function Root() {
  const { user, ready } = useAuth();
  if (!ready) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator size="large" color={colors.brand} />
      </View>
    );
  }
  return (
    <NavigationContainer>
      {user ? <MainTabs admin={isAdmin(user)} /> : <AuthFlow />}
    </NavigationContainer>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AuthProvider>
        <StatusBar style="dark" />
        <Root />
      </AuthProvider>
    </SafeAreaProvider>
  );
}
