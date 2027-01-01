Pod::Spec.new do |s|
  s.name = 'TillerPage'
  s.version = '0.0.1'
  s.summary = 'A web page of a machine, signed in, with a store for each machine'
  s.homepage = 'https://github.com/jrnxf/tiller'
  s.license = 'MIT'
  s.author = 'tiller'
  s.source = { git: '' }
  s.platforms = { :ios => '18.0' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'TillerVault'
  s.source_files = '*.swift'
end
