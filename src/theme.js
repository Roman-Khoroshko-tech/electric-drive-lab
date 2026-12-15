const key = 'rk-theme';
const preference = matchMedia('(prefers-color-scheme: dark)');
const button = document.querySelector('.theme-toggle');
let theme;

function savedTheme() {
  try {
    const saved = localStorage.getItem(key);
    return saved === 'light' || saved === 'dark' ? saved : null;
  } catch {
    return null;
  }
}

function apply(value) {
  theme = value;
  document.documentElement.dataset.theme = theme;
  button.setAttribute('aria-pressed', String(theme === 'dark'));
  document.dispatchEvent(new Event('lab-theme-change'));
}

apply(savedTheme() ?? (preference.matches ? 'dark' : 'light'));
button.addEventListener('click', () => {
  apply(theme === 'dark' ? 'light' : 'dark');
  try {
    localStorage.setItem(key, theme);
  } catch {
    // The current page still supports the selected theme.
  }
});
preference.addEventListener('change', () => {
  if (!savedTheme()) apply(preference.matches ? 'dark' : 'light');
});
window.addEventListener('storage', event => {
  if (event.key === key) apply(savedTheme() ?? (preference.matches ? 'dark' : 'light'));
});

