import { memo, useState, useEffect } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Menu, X, GraduationCap, Home, BookOpen, FileText, BarChart3, Newspaper, User, UserPlus, LogOut } from 'lucide-react'
import MobileAuthSlide, { type AuthSlideType } from './MobileAuthSlide'
import OrbitBrandLogo from './OrbitBrandLogo'
import { useScrollLock } from '../hooks/useScrollLock'
import { useStudentAuth } from '../context/StudentAuthContext'
import {
  getStudentInitials,
  normalizeStudentAvatarUrl,
  resolveStudentDisplayName,
} from '../utils/studentProfile'
import './Navbar.css'

interface NavbarProps {
  forceLang?: 'en'
}

const NavbarComponent = ({ forceLang = 'en' }: NavbarProps) => {
  const { student, isAuthenticated, isPreviewMode, exitStudentPreview } = useStudentAuth()
  const [avatarFailed, setAvatarFailed] = useState(false)
  const [isOpen, setIsOpen] = useState(false)
  const [activeAuthSlide, setActiveAuthSlide] = useState<AuthSlideType>('none')
  const location = useLocation()
  const isAdminRoute = location.pathname === '/admin' || location.pathname.startsWith('/admin/')

  // Lock background scroll when mobile hamburger navigation menu is open
  useScrollLock(isOpen)

  const navLinks = [
    { path: '/', label: 'Home', icon: Home },
    { path: '/dashboard', label: 'Dashboard', icon: BarChart3 },
    { path: '/materials', label: 'Study Materials', icon: BookOpen },
    { path: '/practice', label: 'MCQ Practice', icon: FileText },
    { path: '/mock-tests', label: 'Mock Tests', icon: GraduationCap },
    { path: '/current-affairs', label: 'Current Affairs', icon: Newspaper },
    { path: '/previous-papers', label: 'Previous Papers', icon: FileText },
  ]

  const closeMenu = () => {
    setIsOpen(false)
    setActiveAuthSlide('none')
  }

  const [prevPath, setPrevPath] = useState(location.pathname)
  if (prevPath !== location.pathname) {
    setPrevPath(location.pathname)
    setIsOpen(false)
    setActiveAuthSlide('none')
  }

  // Close mobile drawer on Escape key press
  useEffect(() => {
    if (!isOpen) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isOpen])

  // Ensure auth slide closes if resized to PC / desktop view
  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth > 768) {
        setActiveAuthSlide('none')
      }
    }
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [])

  const handleLoginClick = (e: React.MouseEvent) => {
    // Only use slide toggle on mobile view (<= 768px)
    // On PC / laptop browser, navigate normally to /login
    if (window.innerWidth <= 768) {
      e.preventDefault()
      setIsOpen(false)
      setActiveAuthSlide((prev) => (prev === 'login' ? 'none' : 'login'))
    } else {
      closeMenu()
    }
  }

  const handleRegisterClick = (e: React.MouseEvent) => {
    // Only use slide toggle on mobile view (<= 768px)
    // On PC / laptop browser, navigate normally to /register
    if (window.innerWidth <= 768) {
      e.preventDefault()
      setIsOpen(false)
      setActiveAuthSlide((prev) => (prev === 'register' ? 'none' : 'register'))
    } else {
      closeMenu()
    }
  }

  const handleToggleMenu = () => {
    setIsOpen((prev) => !prev)
    setActiveAuthSlide('none')
  }

  const isNavLinkActive = (targetPath: string): boolean => {
    const p = location.pathname.toLowerCase()
    if (targetPath === '/') {
      return p === '/' || p === ''
    }
    if (targetPath === '/dashboard') {
      return (
        p === '/dashboard' ||
        p.startsWith('/dashboard/') ||
        p.startsWith('/performance-analytics') ||
        p.startsWith('/mark-list') ||
        p.startsWith('/progress-tracker')
      )
    }
    if (targetPath === '/materials') {
      return (
        (p.startsWith('/materials') && !p.startsWith('/materials/practice')) ||
        p.startsWith('/school-materials') ||
        p.startsWith('/study-notes') ||
        p.startsWith('/study-materials')
      )
    }
    if (targetPath === '/practice') {
      return p.startsWith('/practice') || p.startsWith('/materials/practice')
    }
    return p === targetPath || p.startsWith(`${targetPath}/`)
  }

  const hasDesktopRightActions = isPreviewMode || (!isAdminRoute && !isAuthenticated)
  const mobileStudentName = isAuthenticated && student ? resolveStudentDisplayName(student) : ''
  const mobileStudentAvatar = isAuthenticated && student ? normalizeStudentAvatarUrl(student.avatarUrl) : null
  const mobileStudentInitials = isAuthenticated && student ? getStudentInitials(mobileStudentName, student.email) : 'S'

  useEffect(() => {
    setAvatarFailed(false)
  }, [mobileStudentAvatar])

  return (
    <nav
      className="navbar glass notranslate"
      translate="no"
      data-no-translate="true"
      lang={forceLang}
    >
      <div className={`nav-container ${!hasDesktopRightActions ? 'nav-container--centered' : ''}`}>
        <Link
          to="/"
          className="nav-logo notranslate"
          translate="no"
          data-no-translate="true"
          aria-label="TNPSC Aspirant Orbit home"
          onClick={closeMenu}
        >
          <span className="nav-logo-icon-3d">
            <OrbitBrandLogo className="nav-logo-icon" size={24} />
          </span>
          <span className="nav-logo-text-group">
            <span className="nav-logo-text">TNPSC Aspirant Orbit</span>
            <span className="nav-logo-short">Aspirant Orbit</span>
          </span>
        </Link>

        {/* Mobile Right-Side Drawer Click-Outside Backdrop */}
        <div
          className={`nav-mobile-backdrop ${isOpen ? 'active' : ''}`}
          onClick={closeMenu}
          aria-hidden="true"
        />

        <ul
          id="primary-navigation"
          className={`nav-menu notranslate ${isOpen ? 'active' : ''}`}
          translate="no"
          data-no-translate="true"
        >
          {navLinks.map((link) => {
            const Icon = link.icon
            const isActive = isNavLinkActive(link.path)
            return (
              <li key={link.path} className="nav-item">
                <Link
                  to={link.path}
                  className={`nav-link ${isActive ? 'active' : ''}`}
                  onClick={closeMenu}
                  aria-current={isActive ? 'page' : undefined}
                >
                  <Icon size={18} />
                  <span>{link.label}</span>
                </Link>
              </li>
            )
          })}
        </ul>

        <div className="nav-actions">
          {/* Preview Exit Button (Only visible when owner is actively previewing a student view) */}
          {isPreviewMode ? (
            <button
              type="button"
              className="nav-auth-btn"
              onClick={() => {
                exitStudentPreview()
                closeMenu()
              }}
              title="Exit Student Preview and return to Admin Dashboard"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.45rem',
                background: 'linear-gradient(135deg, #f59e0b 0%, #ffd700 100%)',
                color: '#0f172a',
                border: 'none',
                fontWeight: 700,
                padding: '0.35rem 0.85rem',
                borderRadius: '8px',
                cursor: 'pointer',
              }}
            >
              <LogOut size={15} />
              <span className="nav-auth-label">Exit Preview</span>
            </button>
          ) : null}

          {!isAdminRoute && !isAuthenticated && (
            <>
              <Link
                to="/login"
                className={`nav-auth-btn nav-login ${activeAuthSlide === 'login' ? 'active-toggle' : ''}`}
                onClick={handleLoginClick}
                aria-expanded={activeAuthSlide === 'login'}
                aria-label="Toggle login slide"
              >
                <User size={18} />
                <span className="nav-auth-label">Login</span>
              </Link>
              <Link
                to="/register"
                className={`nav-auth-btn nav-register ${activeAuthSlide === 'register' ? 'active-toggle' : ''}`}
                onClick={handleRegisterClick}
                aria-expanded={activeAuthSlide === 'register'}
                aria-label="Toggle register slide"
              >
                <UserPlus size={18} />
                <span>Register</span>
              </Link>
            </>
          )}

          {!isAdminRoute && isAuthenticated && student && (
            <Link
              to="/dashboard/profile"
              className="nav-mobile-student-profile"
              onClick={closeMenu}
              aria-label="Open student profile"
            >
              <span className="nav-mobile-avatar">
                {mobileStudentAvatar && !avatarFailed ? (
                  <img
                    src={mobileStudentAvatar}
                    alt="Student profile"
                    referrerPolicy="no-referrer"
                    onError={() => setAvatarFailed(true)}
                  />
                ) : (
                  <span>{mobileStudentInitials}</span>
                )}
              </span>
            </Link>
          )}

          <button
            type="button"
            className={`nav-toggle ${isOpen ? 'active' : ''}`}
            onClick={handleToggleMenu}
            aria-label={isOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={isOpen}
            aria-controls="primary-navigation"
          >
            {isOpen ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>
      </div>

      {/* Mobile Login and Register Slide Drawer (Student Website Only) */}
      {!isAdminRoute && (
        <MobileAuthSlide
          activeSlide={activeAuthSlide}
          onClose={() => setActiveAuthSlide('none')}
          onSwitchToLogin={() => setActiveAuthSlide('login')}
          onSwitchToRegister={() => setActiveAuthSlide('register')}
        />
      )}
    </nav>
  )
}

const Navbar = memo(NavbarComponent)

export default Navbar
