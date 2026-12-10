export function getServerSideProps({ query, res }) {
  res.setHeader('Cache-Control', 'private, no-store');
  return {
    props: {
      register: query.mode === 'register',
      error:
        query.error === 'format'
          ? 'Use a valid email and a password of 12–72 bytes.'
          : query.error
            ? 'Check your credentials or sign in to your existing account.'
            : '',
    },
  };
}
export default function Login({ register, error }) {
  return (
    <main className="entry">
      <div className="login">
        <div className="brand">
          <i aria-hidden="true" />
          Sentinel
        </div>
        <h1>{register ? 'Create account' : 'Sign in'}</h1>
        <form
          method="post"
          action={'/api/auth/' + (register ? 'register' : 'login')}
        >
          <label>
            Email
            <input type="email" name="email" required autoComplete="email" />
          </label>
          <label>
            Password
            <input
              type="password"
              name="password"
              minLength="12"
              required
              autoComplete={register ? 'new-password' : 'current-password'}
            />
          </label>
          {register && (
            <small>
              Use at least 12 characters. Your operator grants project access.
            </small>
          )}
          {error && <p role="alert">{error}</p>}
          <button className="primary">
            {register ? 'Create account' : 'Sign in'}
          </button>
        </form>
        <a href={register ? '/login' : '/login?mode=register'}>
          {register ? 'Sign in to an existing account' : 'Create an account'}
        </a>
      </div>
    </main>
  );
}
