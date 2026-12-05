import io

# --- 1. Remove About from the navbar -------------------------------------
p = 'src/components/layout/Navbar.jsx'
s = io.open(p, encoding='utf-8').read()

old_nav = """              <Link
                href="/about"
                className={`${styles.navLink} ${pathname === '/about' ? styles.navLinkActive : ''}`}
                aria-current={pathname === '/about' ? 'page' : undefined}
              >
                ABOUT
              </Link>"""
assert old_nav in s, 'about nav link not found'
# The nav is for shopping. About is a story page people look for once, and
# the footer is where they look for it.
s = s.replace(old_nav, "", 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('1. removed ABOUT from the navbar')

# --- 2. Add it to the footer's HELP column -------------------------------
p = 'src/components/layout/Footer.jsx'
s = io.open(p, encoding='utf-8').read()
old_help = """            <Link href="/contact">Contact Us</Link>"""
new_help = """            <Link href="/about">About Us</Link>
            <Link href="/contact">Contact Us</Link>"""
assert old_help in s, 'footer help column not found'
s = s.replace(old_help, new_help, 1)
io.open(p, 'w', encoding='utf-8', newline='').write(s)
print('2. added About Us to the footer')

# --- 3. Fix shipping copy that names a threshold no longer in force ------
p = 'src/lib/banners.js'
s = io.open(p, encoding='utf-8').read()
fixes = [
    ("Free shipping over ₹999, Cash on Delivery, 7-day returns.",
     "Free shipping on every order, Cash on Delivery, 7-day returns."),
    ("headline: 'FREE SHIPPING ON ₹999+',", "headline: 'FREE SHIPPING, ALWAYS',"),
    ("subheadline: 'No hidden charges. Fast delivery across India.',",
     "subheadline: 'On every order, no minimum. Fast delivery across India.',"),
]
for old, new in fixes:
    if old in s:
        s = s.replace(old, new, 1)
        print('3. fixed:', old[:46])
io.open(p, 'w', encoding='utf-8', newline='').write(s)
