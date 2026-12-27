// Branding comes from each installation's own build variables; without them
// the app is neutral and never shows another installation's brand.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveBranding } from '@/app/lib/branding';

test('no variables: neutral, no Rhino name, logo, organization or image', () => {
  const brand = resolveBranding({});
  assert.deepEqual(brand, {
    name: null, productName: 'Access', organization: null, logo: null,
    authBackground: '/branding/auth-background.svg', icon: '/branding/icon.svg',
  });
  assert.doesNotMatch(JSON.stringify(brand), /rhino|parabrisas/i);
});

test('the rhino profile reproduces Rhino\'s look', () => {
  assert.deepEqual(resolveBranding({ profile: 'rhino' }), {
    name: 'Rhino', productName: 'Rhino Access', organization: 'Rhino Automotive Glass',
    logo: '/rhino-logo.png', authBackground: '/parabrisas-medallones-van-camioneta-autobuses.webp',
    icon: '/favicon.ico',
  });
});

test('a customer brands its deployment with variables, overriding any profile', () => {
  const brand = resolveBranding({
    name: ' Acme ', organization: 'Acme Glass S.A.', logo: 'https://cdn.acme.example/logo.png',
    authBackground: '/acme-login.jpg',
  });
  assert.equal(brand.productName, 'Acme Access');
  assert.equal(brand.organization, 'Acme Glass S.A.');
  assert.equal(brand.logo, 'https://cdn.acme.example/logo.png');
  assert.equal(brand.icon, 'https://cdn.acme.example/logo.png', 'a custom logo is the tab icon');
  assert.equal(resolveBranding({ profile: 'rhino', name: 'Acme' }).productName, 'Acme Access');
});

test('bad values fail the build instead of showing something else', () => {
  assert.throws(() => resolveBranding({ profile: 'acme' }), /Unknown NEXT_PUBLIC_BRAND_PROFILE/);
  for (const logo of ['http://cdn.example/logo.png', '//cdn.example/logo.png', 'javascript:alert(1)',
    'logo.png', 'https://user:pw@cdn.example/logo.png', '/logo.png?x=1']) {
    assert.throws(() => resolveBranding({ logo }), /NEXT_PUBLIC_BRAND_LOGO/, logo);
  }
  assert.throws(() => resolveBranding({ name: '<b>x</b>' }), /NEXT_PUBLIC_BRAND_NAME/);
  assert.throws(() => resolveBranding({ organization: 'x'.repeat(61) }), /NEXT_PUBLIC_BRAND_ORGANIZATION/);
});
