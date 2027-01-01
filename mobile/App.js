import React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { NavigationContainer, getPathFromState, getStateFromPath } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider, isAdmin, isStaff, useAuth } from './src/auth';
import { LoginScreen, MfaScreen, RegisterScreen, ForgotScreen } from './src/screens/auth';
import { HomeScreen, ReferScreen, CoursesScreen, FeesScreen, ProfileScreen } from './src/screens/main';
import { colors, Button, Card, Screen, Title } from './src/ui';
import { APP_TITLE, IS_ADMIN_APP, MANAGE_PATH, openOtherPortal } from './src/variant';
import { Text } from 'react-native';

const AuthStack = createNativeStackNavigator();
const AdminStack = createNativeStackNavigator();
const Tabs = createBottomTabNavigator();

const headerStyle = { headerTintColor: colors.brandInk, headerStyle: { backgroundColor: colors.surface }, headerTitleStyle: { fontWeight: '700' }, animation: 'fade' };

// Management screens. In the student phone app this is null and the bundler
// leaves their code out of the APK altogether.
const staffScreens = process.env.EXPO_PUBLIC_APP_VARIANT === 'student' ? null : () => require('./src/screens/staff');
const adminScreens = process.env.EXPO_PUBLIC_APP_VARIANT === 'student' ? null : () => require('./src/screens/admin');

// Website addresses: students at /, management under /manage.
const linking = IS_ADMIN_APP ? {
  prefixes: ['rahiniadmin://'],
  config: {
    screens: {
      Login: 'login',
      Admin: {
        initialRouteName: 'StaffHome',
        screens: Object.fromEntries(['StaffHome', 'Reports', 'StaffSecurity', 'DemoData', 'Users', 'AdminHome', 'Leads', 'Health', 'Security', 'ApiKeys', 'Settings'].map((n) => [n, `Admin/${n}`]))
      },
      Courses: 'Courses',
      Profile: 'Profile'
    }
  },
  getStateFromPath: (path, options) => getStateFromPath(path.replace(/^\/?manage(?=\/|$|\?)/, '') || '/', options),
  getPathFromState: (state, options) => MANAGE_PATH + getPathFromState(state, options)
} : {
  prefixes: ['rahini://'],
  config: { screens: { Register: 'register', Login: 'login', Home: 'Home', Refer: 'Refer', Courses: 'Courses', Fees: 'Fees', Profile: 'Profile' } }
};

function AuthFlow() {
  return (
    <AuthStack.Navigator screenOptions={headerStyle}>
      <AuthStack.Screen name="Login" component={LoginScreen} options={{ title: APP_TITLE }} />
      <AuthStack.Screen name="Mfa" component={MfaScreen} options={{ title: 'Two-factor sign-in' }} />
      {IS_ADMIN_APP ? null : <AuthStack.Screen name="Register" component={RegisterScreen} options={{ title: 'Register' }} />}
      <AuthStack.Screen name="Forgot" component={ForgotScreen} options={{ title: 'Forgot password' }} />
    </AuthStack.Navigator>
  );
}

// Management screens load only when a management account opens them (inline
// require), so students' phones never evaluate that code at start-up.
// The college owner gets the dashboard, both tables and the final report; the
// super administrator also gets the administration screens. The server checks
// every request regardless of what the app shows.
function StaffFlow() {
  const { user } = useAuth();
  const A = adminScreens();
  const S = staffScreens();
  return (
    <AdminStack.Navigator screenOptions={headerStyle}>
      <AdminStack.Screen name="StaffHome" component={S.StaffHome} options={{ title: user.isAdmin ? 'Admin dashboard' : 'Owner dashboard' }} />
      <AdminStack.Screen name="Reports" component={S.LeadReportScreen} options={{ title: 'Final referral report' }} />
      <AdminStack.Screen name="StaffSecurity" component={S.StaffSecurityScreen} options={{ title: 'Two-factor sign-in' }} />
      {user.isAdmin ? (
        <>
          <AdminStack.Screen name="DemoData" component={S.DemoDataScreen} options={{ title: 'Demo data' }} />
          <AdminStack.Screen name="Users" component={S.UsersScreen} options={{ title: 'Users and roles' }} />
          <AdminStack.Screen name="AdminHome" component={A.AdminHome} options={{ title: 'Administration' }} />
      <AdminStack.Screen name="Leads" component={A.LeadsScreen} options={{ title: 'Referral leads' }} />
      <AdminStack.Screen name="Health" component={A.HealthScreen} options={{ title: 'System health' }} />
      <AdminStack.Screen name="Security" component={A.SecurityScreen} options={{ title: 'Security' }} />
      <AdminStack.Screen name="ApiKeys" component={A.ApiKeysScreen} options={{ title: 'API keys' }} />
      <AdminStack.Screen name="Settings" component={A.SettingsScreen} options={{ title: 'Settings' }} />
        </>
      ) : null}
    </AdminStack.Navigator>
  );
}

function MainTabs({ staff, admin }) {
  return (
    <Tabs.Navigator
      screenOptions={{
        ...headerStyle,
        lazy: true, // a tab's screen is built the first time it is opened
        freezeOnBlur: true, // hidden tabs stop re-rendering
        tabBarActiveTintColor: colors.brand,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.line },
        tabBarIcon: () => null,
        tabBarIconStyle: { display: 'none' },
        tabBarLabelStyle: { fontSize: 13, fontWeight: '600', marginBottom: 12 }
      }}
    >
      {staff ? <Tabs.Screen name="Admin" component={StaffFlow} options={{ headerShown: false, title: admin ? 'Admin' : 'Dashboard' }} /> : null}
      {staff ? null : <Tabs.Screen name="Home" component={HomeScreen} />}
      {staff ? null : <Tabs.Screen name="Refer" component={ReferScreen} options={{ title: 'Refer' }} />}
      <Tabs.Screen name="Courses" component={CoursesScreen} />
      {staff ? null : <Tabs.Screen name="Fees" component={FeesScreen} />}
      <Tabs.Screen name="Profile" component={ProfileScreen} />
    </Tabs.Navigator>
  );
}

// Shown to students while the college has paused the service. No data is lost;
// everything returns as soon as the service is resumed.
function PausedScreen() {
  const { paused, refresh, user, signOut } = useAuth();
  const [busy, setBusy] = React.useState(false);
  return (
    <Screen>
      <Title eyebrow="Rahini Paramedical College">Service paused</Title>
      <Card><Text style={{ color: colors.text, fontSize: 16, lineHeight: 24 }}>{paused}</Text></Card>
      <Button title="Try again" loading={busy} onPress={async () => { setBusy(true); try { await refresh(); } catch { /* still paused */ } finally { setBusy(false); } }} />
      {isStaff(user) ? <Button title="Log out" variant="ghost" onPress={signOut} style={{ marginTop: 10 }} /> : null}
    </Screen>
  );
}

// A student account in the admin app, or a management account in the student app.
function WrongAppScreen() {
  const { signOut } = useAuth();
  const other = IS_ADMIN_APP ? 'student portal' : 'admin portal';
  return (
    <Screen>
      <Title eyebrow="Rahini Paramedical College">{IS_ADMIN_APP ? 'This app is for college management' : 'This app is for students'}</Title>
      <Card>
        <Text style={{ color: colors.text, fontSize: 16, lineHeight: 24 }}>
          {IS_ADMIN_APP ? 'You signed in with a student account.' : 'You signed in with a management account.'}
          {openOtherPortal ? ` Please use the ${other}.` : ` Please use the ${IS_ADMIN_APP ? 'Rahini Student Portal' : 'Rahini Admin'} app.`}
        </Text>
      </Card>
      {openOtherPortal ? <Button title={`Open the ${other}`} onPress={openOtherPortal} style={{ marginBottom: 10 }} /> : null}
      <Button title="Log out" variant="ghost" onPress={signOut} />
    </Screen>
  );
}

function Root() {
  const { user, ready, paused } = useAuth();
  if (!ready) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator size="large" color={colors.brand} />
      </View>
    );
  }
  if (user && isStaff(user) !== IS_ADMIN_APP) return <WrongAppScreen />;
  if (user && paused && !isAdmin(user)) return <PausedScreen />;
  if (user && user.mustChangePassword && staffScreens) {
    const S = staffScreens();
    return <S.ForcePasswordScreen />;
  }
  return (
    <NavigationContainer linking={linking}>
      {user ? <MainTabs staff={isStaff(user)} admin={isAdmin(user)} /> : <AuthFlow />}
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
